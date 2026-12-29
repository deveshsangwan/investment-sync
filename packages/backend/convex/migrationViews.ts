import type { Currency } from "@investment-sync/importers";
import {
  valuePortfolioPublication,
  eligibleSnapshots,
  snapshotTimeline,
  holdingsTimeline,
  type PortfolioProjection,
  type HoldingFact,
  type SourceSnapshotFact,
  type ValuationQuote,
} from "@investment-sync/portfolio-domain";
import { v } from "convex/values";
import {
  accountPreferences,
  archivedProjection,
  applyAccountNames,
} from "./model/accountVisibility";
import {
  decodeSourceSnapshot,
  decodePortfolioHolding,
  decodePortfolioTransaction,
  decodePortfolioValuation,
} from "./model/readEncoding";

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
  historyByKind,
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
            const archived = new Set(
              accounts
                .filter((account) => account.isArchived)
                .map((account) => account.key),
            );
            const declarations = version
              ? (await historyByKind(ctx, version._id, "source_snapshot")).map(
                  decodeSourceSnapshot,
                )
              : [];
            const firstDeclaration = declarations
              .filter((fact) => !archived.has(fact.accountKey))
              .map((fact) => fact.snapshotDate)
              .sort()[0];

            const observations =
              version && (!projection.valuations.length || firstDeclaration)
                ? (await historyByKind(ctx, version._id, "holding")).map(
                    decodePortfolioHolding,
                  )
                : [];
            // SQL keeps reported household totals when an archived account
            // has never contributed any facts. Keep the live view unchanged.
            let legacyProjection = projection;
            if (
              visible &&
              version &&
              !observations.some((fact) => archived.has(fact.accountKey)) &&
              !declarations.some((fact) => archived.has(fact.accountKey))
            ) {
              const transactions = await historyByKind(
                ctx,
                version._id,
                "transaction",
              );
              if (
                !transactions.some((doc) =>
                  archived.has(decodePortfolioTransaction(doc).accountKey),
                )
              ) {
                const valuations = (
                  await historyByKind(ctx, version._id, "valuation")
                ).map(decodePortfolioValuation);
                legacyProjection = {
                  ...projection,
                  valuations,
                  hasExplicitValuations: valuations.length > 0,
                };
              }
            }

            return JSON.stringify(
              legacyOverview(
                legacyProjection,
                args.quote,
                eligibleSnapshots(observations),
                declarations,
                archived,
                firstDeclaration,
              ),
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
          const detail = valuePortfolioPublication(
            named(projection),
            args.quote,
            {
              view: "assetClassDetail",
              assetClass: args.assetClass,
            },
          );
          if (args.timelinePolicy === "legacySpot") {
            // SQL counts only reported profit here. Live summaries also
            // infer missing profit from the holding's cost and value.
            let profit = 0;
            let invested = 0;
            for (const holding of detail.holdings) {
              profit += holding.pnlAmountInInr ?? 0;
              invested += holding.investedAmountInInr;
            }
            detail.summary.pnlAmount = Math.round(profit * 100) / 100;
            detail.summary.pnlPercent =
              invested === 0
                ? 0
                : Math.round((profit / invested) * 100 * 100) / 100;
          }

          return JSON.stringify(detail);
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
  holdings: HoldingFact[],
  declarations: SourceSnapshotFact[],
  archived: ReadonlySet<string>,
  firstDeclaration?: string,
) {
  const overview = valuePortfolioPublication(
    { ...projection, timeline: [] },
    quote,
    { view: "overview" },
  );
  const rate = quote.status === "unavailable" ? undefined : Number(quote.rate);
  const hasValuations = projection.valuations.length > 0;

  // SQL obtains a quote for all retained observations before it joins
  // declared positions to the reported valuation timeline.
  if (
    firstDeclaration &&
    rate === undefined &&
    holdings.some(
      (fact) =>
        !archived.has(fact.accountKey) &&
        fact.snapshotDate < firstDeclaration &&
        fact.row.currency === "USD",
    )
  )
    throw new Error("USD/INR exchange rate is unavailable");

  function point(snapshotDate: string, rows: LegacyAmount[]) {
    let invested = 0;
    let current = 0;
    let profit = 0;

    // SQL converts each holding before summing in display order. Aggregating
    // by currency first can move half-paise values across a rounding boundary.
    for (const row of rows) {
      if (rate === undefined && row.currency === "USD")
        throw new Error("USD/INR exchange rate is unavailable");
      const multiplier =
        row.currency === "INR" ? 1 : row.currency === "USD" ? (rate ?? 0) : 0;
      const cost = Number(row.investedAmount);
      const value = Number(row.currentValue);
      invested += cost * multiplier;
      current += value * multiplier;
      profit += Number(row.pnlAmount ?? value - cost) * multiplier;
    }

    return {
      snapshotDate,
      investedAmount: Math.round(invested * 100) / 100,
      currentValue: Math.round(current * 100) / 100,
      ...(hasValuations ? { pnlAmount: Math.round(profit * 100) / 100 } : {}),
      currency: "INR" as const,
    };
  }

  const byDate = new Map<string, ReturnType<typeof point>>();
  if (!hasValuations) {
    // Until the first declaration only observations made that day count.
    const daily = holdings.filter(
      (fact) =>
        !archived.has(fact.accountKey) &&
        (!firstDeclaration || fact.snapshotDate < firstDeclaration),
    );
    for (const { snapshotDate, displayAmounts } of snapshotTimeline(daily)) {
      const rows = (displayAmounts ?? []).map(
        ([currency, investedAmount, currentValue]) => ({
          currency,
          investedAmount,
          currentValue,
        }),
      );
      byDate.set(snapshotDate, point(snapshotDate, rows));
    }
  }

  if (firstDeclaration) {
    const visibleDates = new Set(
      [...holdings, ...declarations]
        .filter((fact) => !archived.has(fact.accountKey))
        .map((fact) => fact.snapshotDate),
    );
    holdingsTimeline(holdings, declarations, [], archived, (date, current) => {
      if (date >= firstDeclaration && visibleDates.has(date))
        byDate.set(
          date,
          point(
            date,
            current.map((fact) => fact.row),
          ),
        );
    });
  }

  // A persisted valuation overrides selected holdings on its reporting date.
  for (const valuation of projection.valuations)
    byDate.set(
      valuation.valuationDate,
      point(valuation.valuationDate, [valuation]),
    );

  const timeline = [...byDate.values()].sort((a, b) =>
    a.snapshotDate.localeCompare(b.snapshotDate),
  );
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

interface LegacyAmount {
  currency: Currency;
  investedAmount: number | string;
  currentValue: number | string;
  pnlAmount?: number | string;
}
