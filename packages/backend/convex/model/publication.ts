import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { decodeFact } from "./portfolioEncoding";
import { publicationLimits } from "./publicationStages";

export async function requirePublication(
  ctx: QueryCtx,
  versionId: Id<"portfolioVersions">,
  attempt: number,
  now?: number,
) {
  const version = await ctx.db.get("portfolioVersions", versionId);
  if (
    !version ||
    version.publicationState !== "building" ||
    version.attempt !== attempt
  )
    throw new Error("Publication attempt is no longer active");
  if (now !== undefined && (version.leaseExpiresAt ?? 0) <= now)
    throw new Error("Publication lease expired");
  const household = await ctx.db.get("households", version.householdId);
  const batch = version.batchId
    ? await ctx.db.get("importBatches", version.batchId)
    : null;
  if (
    !household ||
    !batch ||
    household.publishingVersionId !== versionId ||
    batch.publishingVersionId !== versionId ||
    batch.status !== "publishing" ||
    household.activePortfolioVersionId !== version.baseVersionId
  )
    throw new Error("Publication base or publishing slot changed");
  return { version, household, batch };
}

export async function isDuplicateImport(
  ctx: QueryCtx,
  batch: Doc<"importBatches">,
) {
  const duplicate = await ctx.db
    .query("importDedupeKeys")
    .withIndex("by_householdId_and_key", (q) =>
      q
        .eq("householdId", batch.householdId)
        .eq("key", `${batch.contentHash}:${batch.parserVersion}`),
    )
    .unique();

  return duplicate !== null;
}

export async function importedPosition(
  ctx: QueryCtx,
  versionId: Id<"portfolioVersions"> | undefined,
  positionKey: string,
) {
  if (!versionId) return null;

  return ctx.db
    .query("portfolioPositions")
    .withIndex("by_versionId_and_positionKey", (q) =>
      q.eq("versionId", versionId).eq("positionKey", positionKey),
    )
    .unique();
}

export async function policySnapshot(
  ctx: QueryCtx,
  householdId: Id<"households">,
  positionKey: string,
) {
  const snapshot = await ctx.db
    .query("holdingSnapshots")
    .withIndex("by_householdId_and_positionKey_and_date", (q) =>
      q.eq("householdId", householdId).eq("positionKey", positionKey),
    )
    .order("desc")
    .first();

  if (!snapshot) return null;

  return {
    date: snapshot.date,
    batchId: snapshot.batchId,
    ...decodeFact(snapshot.factJson),
  };
}

export async function requireCurrentPolicySnapshot(
  ctx: QueryCtx,
  household: Doc<"households">,
  positionKey: string,
) {
  const position = await importedPosition(
    ctx,
    household.activePortfolioVersionId,
    positionKey,
  );
  const snapshot =
    position?.status === "current"
      ? await policySnapshot(ctx, household._id, positionKey)
      : null;

  if (!snapshot) {
    throw new ConvexError({
      code: "NOT_FOUND",
      message:
        "This imported policy is no longer current. Update it in the source workbook.",
    });
  }

  return snapshot;
}

export async function policyEntryId(
  ctx: QueryCtx,
  policy: Doc<"manualPolicies">,
  snapshot: Awaited<ReturnType<typeof policySnapshot>>,
) {
  const { latestBatchId } = policy;
  if (
    !policy.importedPositionKey ||
    !snapshot?.batchId ||
    !latestBatchId ||
    latestBatchId === snapshot.batchId
  ) {
    return latestBatchId;
  }

  // A failed attempt and the workbook that replaces it can share a sequence.
  // A backdated manual edit can also be newer than the displayed snapshot.
  const attempt = await ctx.db
    .query("portfolioVersions")
    .withIndex("by_batchId", (q) => q.eq("batchId", latestBatchId))
    .order("desc")
    .first();

  return attempt && attempt.sequence > snapshot.provenance.sequence
    ? latestBatchId
    : snapshot.batchId;
}

export async function commitBatch(
  ctx: MutationCtx,
  batch: Doc<"importBatches">,
  options: {
    stress?: boolean;
    forceFailure?: boolean;
    reviewedSequence?: number;
  } = {},
) {
  if (batch.status === "committed" && batch.committedVersionId) {
    const version = await ctx.db.get(
      "portfolioVersions",
      batch.committedVersionId,
    );
    if (!version || version.householdId !== batch.householdId)
      throw new Error("Missing committed portfolio version");
    return {
      status: "committed" as const,
      versionId: version._id,
      sequence: version.sequence,
      digest: version.digest,
    };
  }

  const policy = batch.manualPolicyId
    ? await ctx.db.get("manualPolicies", batch.manualPolicyId)
    : null;
  if (
    batch.manualPolicyId &&
    (!policy ||
      policy.householdId !== batch.householdId ||
      policy.latestBatchId !== batch._id)
  ) {
    throw new ConvexError({
      code: "CONFLICT",
      message:
        "This entry has been replaced by a newer value. Open the policy to update it.",
    });
  }

  if (batch.status === "publishing" && batch.publishingVersionId) {
    const version = await ctx.db.get(
      "portfolioVersions",
      batch.publishingVersionId,
    );
    if (!version) throw new Error("Missing publishing portfolio version");

    if ((version.leaseExpiresAt ?? 0) <= Date.now())
      throw new ConvexError({
        code: "PUBLICATION_EXPIRED",
        message:
          "Publication timed out. Wait for recovery, then retry this import.",
      });

    await requirePublication(
      ctx,
      version._id,
      version.attempt ?? 0,
      Date.now(),
    );
    return {
      status: "publishing" as const,
      versionId: version._id,
      sequence: version.sequence,
      digest: version.digest,
    };
  }
  if (
    batch.status !== "parsed" ||
    !batch.contentHash ||
    !batch.parserVersion ||
    batch.rowCount < 1
  )
    throw new ConvexError({
      code: "CONFLICT",
      message: "Only a parsed import can be committed",
    });
  const household = await ctx.db.get("households", batch.householdId);
  if (!household) throw new ConvexError({ code: "NOT_FOUND" });

  if (policy?.importedPositionKey && batch.publicationAttempt) {
    const snapshot = await requireCurrentPolicySnapshot(
      ctx,
      household,
      policy.importedPositionKey,
    );

    if ((await policyEntryId(ctx, policy, snapshot)) !== batch._id) {
      throw new ConvexError({
        code: "CONFLICT",
        message: "This policy has changed. Reload it before saving.",
      });
    }
  }

  if (household.publishingVersionId)
    throw new ConvexError({
      code: "PUBLISHING_CONFLICT",
      message: "Another import is publishing. Retry after it completes.",
    });
  if (await isDuplicateImport(ctx, batch))
    throw new ConvexError({ code: "DUPLICATE_IMPORT" });

  if (
    options.reviewedSequence !== undefined &&
    options.reviewedSequence !== (household.publicationSequence ?? 0)
  )
    throw new ConvexError({ code: "CONFLICT" });

  const attempt = (batch.publicationAttempt ?? 0) + 1;
  const sequence = (household.publicationSequence ?? 0) + 1;
  const versionId = await ctx.db.insert("portfolioVersions", {
    householdId: household._id,
    batchId: batch._id,
    sequence,
    digest: "",
    createdAt: Date.now(),
    factCount: 0,
    currentCount: 0,
    exitedCount: 0,
    expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
    publicationState: "building",
    cleanupState: "pending",
    ownerUserId: household.ownerUserId,
    baseVersionId: household.activePortfolioVersionId,
    attempt,
    leaseExpiresAt: Date.now() + publicationLimits.leaseMs,
    stress: options.stress,
    forcedFailure: options.forceFailure,
  });
  await ctx.db.patch("households", household._id, {
    publishingVersionId: versionId,
  });
  await ctx.db.patch("importBatches", batch._id, {
    status: "publishing",
    publicationAttempt: attempt,
    publishingVersionId: versionId,
    errorMessage: undefined,
  });
  await ctx.scheduler.runAfter(
    0,
    internal.actions.publishPortfolio.publishPortfolio,
    { versionId, attempt },
  );
  await ctx.scheduler.runAfter(
    publicationLimits.leaseMs,
    internal.publicationWorkers.expire,
    { versionId, attempt },
  );
  return { status: "publishing" as const, versionId, sequence, digest: "" };
}
