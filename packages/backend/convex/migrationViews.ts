import {
  valuePortfolioPublication,
  timelinePoint,
  type PortfolioProjection,
  type NativeTimelinePoint,
  type ValuationQuote,
} from "@investment-sync/portfolio-domain";
import { v } from "convex/values";
import {
  accountPreferences,
  archivedProjection,
  applyAccountNames,
} from "./model/accountVisibility";
import { decodeSourceSnapshot } from "./model/readEncoding";
import { portfolioLimits, capacityError } from "./model/portfolioLimits";
import { readHistoricalRates } from "./model/currencyRates";
import { internalQuery } from "./_generated/server";
import {
  migrationTarget,
  requireMigration,
  requireCompleteInput,
} from "./model/migration";
import {
  assetClassProjection,
  emptyProjection,
  holdingDetailProjection,
  overviewProjection,
  positionsProjection,
  resolvePositionKey,
} from "./model/portfolioReads";
import { assetClassValidator } from "./model/portfolioValidators";

const quoteValidator = v.union(
  v.object({ status: v.literal("unavailable") }),
  v.object({
    status: v.union(v.literal("fresh"), v.literal("stale")),
    rate: v.string(),
    fetchedAt: v.string(),
    provider: v.literal("frankfurter"),
  }),
);

export const portfolioView = internalQuery({
  args: {
    runKey: v.string(),
    legacyHouseholdId: v.optional(v.string()),
    targetHouseholdId: v.optional(v.id("households")),
    view: v.union(
      v.literal("overview"),
      v.literal("positions"),
      v.literal("holdingDetail"),
      v.literal("assetClassDetail"),
    ),
    positionKey: v.optional(v.string()),
    assetClass: v.optional(assetClassValidator),
    quote: quoteValidator,
    timelinePolicy: v.optional(v.literal("legacySpot")),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const run = await requireMigration(ctx, args.runKey);
    requireCompleteInput(run);
    if (
      args.legacyHouseholdId !== undefined &&
      args.targetHouseholdId !== undefined
    )
      throw new Error("Choose one legacy or target household ID");
    const household =
      args.legacyHouseholdId !== undefined
        ? await migrationTarget(
            ctx,
            args.runKey,
            "households",
            args.legacyHouseholdId,
            "households",
          )
        : args.targetHouseholdId !== undefined
          ? await ctx.db.get("households", args.targetHouseholdId)
          : null;
    if (!household)
      throw new Error("A valid legacy or target household ID is required");
    const version = household.activePortfolioVersionId
      ? await ctx.db.get(
          "portfolioVersions",
          household.activePortfolioVersionId,
        )
      : null;
    if (version && version.householdId !== household._id)
      throw new Error(
        "Active migration portfolio belongs to another household",
      );
    const active = version ? { household, version } : null;
    const accounts = active ? await accountPreferences(ctx, active) : [];
    const visible = active
      ? await archivedProjection(ctx, active, accounts)
      : null;
    const named = (projection: PortfolioProjection) =>
      applyAccountNames(projection, accounts);

    try {
      switch (args.view) {
        case "overview": {
          const projection = named(
            active
              ? (visible ?? (await overviewProjection(ctx, active))).projection
              : emptyProjection(),
          );
          if (args.timelinePolicy === "legacySpot") {
            const declarations =
              version && projection.valuations.length && projection.asOfDate
                ? await ctx.db
                    .query("portfolioHistoryFacts")
                    .withIndex("by_versionId_and_kind_and_key", (q) =>
                      q
                        .eq("versionId", version._id)
                        .eq("kind", "source_snapshot"),
                    )
                    .take(portfolioLimits.historyFacts + 1)
                : [];
            if (declarations.length > portfolioLimits.historyFacts)
              capacityError("Declaration history exceeds migration capacity");
            const firstDeclaration = declarations
              .map((row) => decodeSourceSnapshot(row).snapshotDate)
              .sort()[0];

            return JSON.stringify(
              legacyOverview(projection, args.quote, firstDeclaration),
            );
          }

          const dates = projection.timeline
            .filter((point) =>
              point.totals.some(
                (total) =>
                  total.currency === "USD" &&
                  (Number(total.currentValue) !== 0 ||
                    Number(total.investedAmount) !== 0),
              ),
            )
            .map((point) => point.snapshotDate);
          const historicalRates = await readHistoricalRates(ctx, dates);
          return JSON.stringify(
            valuePortfolioPublication(
              projection,
              { ...args.quote, historicalRates },
              { view: "overview" },
            ),
          );
        }
        case "positions": {
          const projection = active
            ? (visible ?? (await positionsProjection(ctx, active))).projection
            : emptyProjection();
          return JSON.stringify(
            valuePortfolioPublication(named(projection), args.quote, {
              view: "positions",
            }),
          );
        }
        case "holdingDetail": {
          if (!args.positionKey)
            throw new Error(
              "Holding detail requires positionKey or legacy UUID",
            );
          const model = visible
            ? {
                ...visible,
                positionKey: await resolvePositionKey(
                  ctx,
                  household._id,
                  args.positionKey,
                ),
              }
            : active
              ? await holdingDetailProjection(ctx, active, args.positionKey)
              : null;
          return JSON.stringify(
            model
              ? valuePortfolioPublication(named(model.projection), args.quote, {
                  view: "holdingDetail",
                  positionKey: model.positionKey,
                })
              : null,
          );
        }
        case "assetClassDetail": {
          if (!args.assetClass)
            throw new Error("Asset class detail requires assetClass");
          const projection = active
            ? (
                visible ??
                (await assetClassProjection(ctx, active, args.assetClass))
              ).projection
            : emptyProjection();
          return JSON.stringify(
            valuePortfolioPublication(named(projection), args.quote, {
              view: "assetClassDetail",
              assetClass: args.assetClass,
            }),
          );
        }
      }
    } catch (error) {
      if (
        args.quote.status === "unavailable" &&
        error instanceof Error &&
        error.message === "USD/INR exchange rate is unavailable"
      )
        return JSON.stringify({ error: "CurrencyRateUnavailableError" });
      throw error;
    }
  },
});

// Historical SQL used the frozen quote for every point and ended its chart
// at the latest report date. This comparison must never backfill live rates.
function legacyOverview(
  projection: PortfolioProjection,
  quote: ValuationQuote,
  firstDeclaration?: string,
) {
  const overview = valuePortfolioPublication(
    { ...projection, timeline: [] },
    quote,
    { view: "overview" },
  );
  const rate = quote.status === "unavailable" ? undefined : Number(quote.rate);
  const timeline = legacyPoints(projection, firstDeclaration).map((point) => {
    if (
      rate === undefined &&
      point.totals.some((total) => total.currency === "USD")
    )
      throw new Error("USD/INR exchange rate is unavailable");
    return timelinePoint(point, rate, projection.hasExplicitValuations);
  });
  const { asOfDate, investedAmount, currentValue, pnlAmount } =
    overview.summary;
  const last = timeline.at(-1);
  if (asOfDate && (!last || asOfDate >= last.snapshotDate)) {
    if (asOfDate === last?.snapshotDate) timeline.pop();
    timeline.push({
      snapshotDate: asOfDate,
      investedAmount,
      currentValue,
      pnlAmount,
      currency: "INR",
    });
  }
  return { ...overview, timeline };
}

function legacyPoints(
  projection: PortfolioProjection,
  firstDeclaration?: string,
) {
  if (!projection.valuations.length) return projection.timeline;

  const byDate = new Map<string, NativeTimelinePoint>();
  for (const {
    valuationDate,
    currency,
    investedAmount,
    currentValue,
    pnlAmount,
  } of projection.valuations) {
    const point = byDate.get(valuationDate) ?? {
      snapshotDate: valuationDate,
      totals: [],
    };
    point.totals.push({
      currency,
      investedAmount,
      currentValue,
      pnlAmount: pnlAmount ?? "0",
    });
    byDate.set(valuationDate, point);
  }

  if (firstDeclaration) {
    for (const point of projection.timeline)
      if (
        point.snapshotDate >= firstDeclaration &&
        !byDate.has(point.snapshotDate)
      )
        byDate.set(point.snapshotDate, point);
  }
  return [...byDate.values()].sort((a, b) =>
    a.snapshotDate.localeCompare(b.snapshotDate),
  );
}
