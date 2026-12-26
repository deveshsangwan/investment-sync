import {
  previewHoldingChanges,
  type PortfolioFact,
} from "@investment-sync/portfolio-domain";
import { decodeFact } from "./model/portfolioEncoding";
import { portfolioLimits, capacityError } from "./model/portfolioLimits";
import { withMutationDiagnostics } from "./model/errors";
import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { requireCurrentMembership, requireOwner } from "./model/auth";
import { importLimits, storageChecksumToHex } from "./model/importLimits";
import {
  batchToView,
  beginParse,
  requireBatch,
  readVerifiedRows,
  sourceFile,
} from "./model/imports";
import { batchView } from "./model/importValidators";
import { commitBatch, isDuplicateImport } from "./model/publication";
import { commitResultValidator } from "./model/portfolioValidators";
import { requireApplicationWritesEnabled } from "./model/migrationFreeze";

export const commit = mutation({
  args: {
    batchId: v.id("importBatches"),
    reviewedSequence: v.optional(v.number()),
  },
  returns: commitResultValidator,
  handler: async (ctx, { batchId, reviewedSequence }) =>
    withMutationDiagnostics("imports.commit", { batchId }, async () => {
      requireApplicationWritesEnabled();
      return commitBatch(ctx, await requireBatch(ctx, batchId, true), {
        reviewedSequence,
      });
    }),
});

export const createUpload = mutation({
  args: {
    fileName: v.string(),
    mimeType: v.optional(v.string()),
    sizeBytes: v.number(),
  },
  returns: v.object({ batchId: v.id("importBatches"), uploadUrl: v.string() }),
  handler: async (ctx, args) =>
    withMutationDiagnostics("imports.createUpload", args, async () => {
      requireApplicationWritesEnabled();
      const { user, household } = await requireOwner(ctx);
      if (
        !args.fileName.trim() ||
        args.fileName.length > 255 ||
        !/\.(csv|xlsx)$/i.test(args.fileName)
      )
        throw new ConvexError({
          code: "VALIDATION",
          message: "Import files must be CSV or XLSX files",
        });
      if (
        !Number.isSafeInteger(args.sizeBytes) ||
        args.sizeBytes < 1 ||
        args.sizeBytes > importLimits.fileBytes
      )
        throw new ConvexError({
          code: "CAPACITY",
          message: "Import files must be 256 KiB or smaller",
        });
      const mimeType = args.mimeType?.trim().toLowerCase();
      if (
        mimeType &&
        ![
          "text/csv",
          "application/csv",
          "application/vnd.ms-excel",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ].includes(mimeType)
      )
        throw new ConvexError({
          code: "VALIDATION",
          message: "Import file type is not supported",
        });

      const batchId = await ctx.db.insert("importBatches", {
        ...args,
        mimeType,
        householdId: household._id,
        uploaderId: user._id,
        status: "awaiting_upload",
        attempt: 0,
        createdAt: Date.now(),
        rowCount: 0,
        normalizedBytes: 0,
        previewRowsJson: "[]",
        warnings: [],
      });
      await ctx.db.insert("sourceFiles", {
        batchId,
        householdId: household._id,
        uploaderId: user._id,
        status: "reserved",
        expiresAt: Date.now() + importLimits.uploadGraceMs,
      });
      return { batchId, uploadUrl: await ctx.storage.generateUploadUrl() };
    }),
});

export const attachUpload = mutation({
  args: { batchId: v.id("importBatches"), storageId: v.id("_storage") },
  returns: v.id("importBatches"),
  handler: async (ctx, args) =>
    withMutationDiagnostics("imports.attachUpload", args, async () => {
      requireApplicationWritesEnabled();
      const batch = await requireBatch(ctx, args.batchId, true);
      const file = await sourceFile(ctx, batch._id);
      if (file.storageId === args.storageId) return batch._id;
      if (
        batch.status !== "awaiting_upload" ||
        file.status !== "reserved" ||
        file.expiresAt <= Date.now()
      )
        throw new ConvexError({
          code: "CONFLICT",
          message: "Upload reservation has expired or already been used",
        });
      const claimed = await ctx.db
        .query("sourceFiles")
        .withIndex("by_storageId", (q) => q.eq("storageId", args.storageId))
        .unique();
      if (claimed) throw new ConvexError({ code: "NOT_FOUND" });
      const metadata = await ctx.db.system.get("_storage", args.storageId);
      if (
        !metadata ||
        metadata._creationTime < batch.createdAt ||
        metadata.size !== batch.sizeBytes ||
        metadata.size > importLimits.fileBytes ||
        (batch.mimeType && metadata.contentType !== batch.mimeType)
      )
        throw new ConvexError({
          code: "VALIDATION",
          message: "Uploaded file metadata does not match the reservation",
        });

      await ctx.db.patch("sourceFiles", file._id, {
        storageId: args.storageId,
        status: "stored",
        expiresAt: Date.now() + importLimits.retentionMs,
        sizeBytes: metadata.size,
        contentHash: storageChecksumToHex(metadata.sha256),
      });
      const attempt = await beginParse(ctx, batch);
      await ctx.scheduler.runAfter(
        0,
        internal.actions.parseImport.parseImport,
        {
          batchId: batch._id,
          attempt,
        },
      );
      return batch._id;
    }),
});

export const retryParse = mutation({
  args: { batchId: v.id("importBatches") },
  returns: v.id("importBatches"),
  handler: async (ctx, { batchId }) =>
    withMutationDiagnostics("imports.retryParse", { batchId }, async () => {
      requireApplicationWritesEnabled();
      const batch = await requireBatch(ctx, batchId, true);
      if (
        batch.status !== "failed" &&
        !(
          batch.status === "parsing" &&
          (batch.leaseExpiresAt ?? Infinity) <= Date.now()
        )
      )
        throw new ConvexError({
          code: "CONFLICT",
          message: "Only a failed or timed-out parse can be retried",
        });
      const file = await sourceFile(ctx, batchId);
      if (
        !file.storageId ||
        file.status !== "stored" ||
        file.expiresAt <= Date.now()
      )
        throw new ConvexError({
          code: "NOT_FOUND",
          message: "Source file is no longer available",
        });
      const attempt = await beginParse(ctx, batch);
      await ctx.scheduler.runAfter(
        0,
        internal.actions.parseImport.parseImport,
        {
          batchId,
          attempt,
        },
      );
      await ctx.scheduler.runAfter(0, internal.importCleanup.obsoleteChunks, {
        batchId,
        beforeAttempt: attempt,
      });
      return batchId;
    }),
});

export const get = query({
  args: { batchId: v.id("importBatches") },
  returns: batchView,
  handler: async (ctx, { batchId }) =>
    batchToView(ctx, await requireBatch(ctx, batchId)),
});

export const list = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(batchView),
  handler: async (ctx, args) => {
    const { household } = await requireCurrentMembership(ctx);
    if (args.paginationOpts.numItems > 50)
      throw new ConvexError({
        code: "CAPACITY",
        message: "Page size must not exceed 50",
      });
    const result = await ctx.db
      .query("importBatches")
      .withIndex("by_householdId", (q) => q.eq("householdId", household._id))
      .order("desc")
      .paginate(args.paginationOpts);
    return {
      ...result,
      page: await Promise.all(
        result.page.map((batch) => batchToView(ctx, batch)),
      ),
    };
  },
});

export const latestCommitted = query({
  args: {},
  returns: v.union(batchView, v.null()),
  handler: async (ctx) => {
    const { household } = await requireCurrentMembership(ctx);
    const batch = await ctx.db
      .query("importBatches")
      .withIndex("by_householdId_and_status_and_committedAt", (query) =>
        query.eq("householdId", household._id).eq("status", "committed"),
      )
      .order("desc")
      .first();

    return batch ? batchToView(ctx, batch) : null;
  },
});

export const review = query({
  args: { batchId: v.id("importBatches") },
  returns: v.union(
    v.null(),
    v.object({ duplicate: v.literal(true) }),
    v.object({
      duplicate: v.literal(false),
      sequence: v.number(),
      rowsJson: v.string(),
      changes: v.array(
        v.object({
          status: v.union(
            v.literal("new"),
            v.literal("updated"),
            v.literal("unchanged"),
            v.literal("exited"),
          ),
          account: v.string(),
          archived: v.boolean(),
          name: v.string(),
          currency: v.string(),
          previousValue: v.union(v.string(), v.null()),
          value: v.union(v.string(), v.null()),
        }),
      ),
    }),
  ),
  handler: async (ctx, { batchId }) => {
    const batch = await requireBatch(ctx, batchId, true);

    if (batch.status !== "parsed" || !batch.parserVersion) return null;
    if (await isDuplicateImport(ctx, batch))
      return { duplicate: true as const };

    const household = await ctx.db.get("households", batch.householdId);
    if (!household) throw new ConvexError({ code: "NOT_FOUND" });

    const sequence = household.publicationSequence ?? 0;
    const rows = await readVerifiedRows(ctx, batch);
    const existingFacts: PortfolioFact[] = [];

    for (const table of ["holdingSnapshots", "sourceSnapshots"] as const) {
      const facts = await ctx.db
        .query(table)
        .withIndex("by_householdId_and_key", (q) =>
          q.eq("householdId", batch.householdId),
        )
        .take(portfolioLimits.facts - existingFacts.length + 1);

      if (existingFacts.length + facts.length > portfolioLimits.facts)
        capacityError(
          "Household history exceeds the supported publication capacity",
        );

      for (const fact of facts) existingFacts.push(decodeFact(fact.factJson));
    }

    const accounts = await ctx.db
      .query("accounts")
      .withIndex("by_householdId_and_key", (q) =>
        q.eq("householdId", batch.householdId),
      )
      .take(portfolioLimits.accounts + 1);
    if (accounts.length > portfolioLimits.accounts)
      capacityError("Household account capacity exceeded");

    const preferences = new Map(
      accounts.map((account) => [account.key, account]),
    );
    const changes = previewHoldingChanges({
      existingFacts,
      batch: {
        id: batch._id,
        parserVersion: batch.parserVersion,
        sequence: sequence + 1,
        fallbackDate: new Date(batch.createdAt).toISOString().slice(0, 10),
        rows,
      },
    });

    return {
      duplicate: false as const,
      sequence,
      rowsJson: JSON.stringify(rows),
      changes: changes.map(({ status, holding, previous }) => {
        const account = preferences.get(holding.accountKey);

        return {
          status,
          account: account?.displayName ?? holding.row.accountName,
          archived: account?.isArchived ?? false,
          name: holding.row.instrumentName,
          currency: holding.row.currency,
          previousValue: previous?.row.currentValue ?? null,
          value: status === "exited" ? null : holding.row.currentValue,
        };
      }),
    };
  },
});
