import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { hasMigrationWriteFreeze } from "./model/migrationFreeze";
import {
  projectionRange,
  projectionTables,
} from "./model/publicationProjection";

export const cleanupVersion = internalMutation({
  args: { versionId: v.id("portfolioVersions"), stage: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (hasMigrationWriteFreeze()) return null;
    const version = await ctx.db.get("portfolioVersions", args.versionId);
    if (
      !version ||
      version.projectionDeletedAt ||
      version.expiresAt > Date.now() ||
      version.publicationState === "building"
    )
      return null;
    const household = await ctx.db.get("households", version.householdId);
    const candidate = household?.publishingVersionId
      ? await ctx.db.get("portfolioVersions", household.publishingVersionId)
      : null;
    if (
      household?.activePortfolioVersionId === version._id ||
      candidate?.baseVersionId === version._id
    )
      return null;
    const table = projectionTables[args.stage];
    if (!table) throw new Error("Invalid publication cleanup stage");

    const rows = await projectionRange(ctx, version._id, table).take(100);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === 100)
      await ctx.scheduler.runAfter(
        0,
        internal.publicationCleanup.cleanupVersion,
        args,
      );
    else if (args.stage + 1 < projectionTables.length)
      await ctx.scheduler.runAfter(
        0,
        internal.publicationCleanup.cleanupVersion,
        { ...args, stage: args.stage + 1 },
      );
    else
      await ctx.db.patch("portfolioVersions", version._id, {
        projectionDeletedAt: Date.now(),
        cleanupState: "done",
        rootManifest: undefined,
      });
    return null;
  },
});

export const sweep = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (hasMigrationWriteFreeze()) return null;
    const page = await ctx.db
      .query("portfolioVersions")
      .withIndex("by_cleanupState_and_expiresAt", (q) =>
        q.eq("cleanupState", "pending").lte("expiresAt", Date.now()),
      )
      .paginate({ cursor: args.cursor, numItems: 20 });
    for (const version of page.page) {
      if (version.publicationState === "building") continue;

      const household = await ctx.db.get("households", version.householdId);
      if (household?.activePortfolioVersionId === version._id) continue;

      const candidate = household?.publishingVersionId
        ? await ctx.db.get("portfolioVersions", household.publishingVersionId)
        : null;
      if (candidate?.baseVersionId === version._id) continue;

      await ctx.scheduler.runAfter(
        0,
        internal.publicationCleanup.cleanupVersion,
        { versionId: version._id, stage: 0 },
      );
    }
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.publicationCleanup.sweep, {
        cursor: page.continueCursor,
      });
    return null;
  },
});
