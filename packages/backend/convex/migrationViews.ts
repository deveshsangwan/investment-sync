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
    const archived = new Set(
      accounts
        .filter((account) => account.isArchived)
        .map((account) => account.key),
    );
    const quote = { ...args.quote, timelinePolicy: args.timelinePolicy };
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
            const history = async (kind: "source_snapshot" | "holding") => {
              if (visible)
                return visible.history.filter((doc) => doc.kind === kind);
              return version ? historyByKind(ctx, version._id, kind) : [];
            };
            const declarations = (await history("source_snapshot")).map(
              decodeSourceSnapshot,
            );
            const firstDeclaration = firstVisibleDeclaration(
              declarations,
              archived,
            );
            const observations =
              !projection.valuations.length || firstDeclaration
                ? (await history("holding")).map(decodePortfolioHolding)
                : [];

            // SQL keeps reported household totals when an archived account
            // has never contributed any facts. Keep the live view unchanged.
            let legacyProjection = projection;
            if (
              visible &&
              !observations.some((fact) => archived.has(fact.accountKey)) &&
              !declarations.some((fact) => archived.has(fact.accountKey))
            ) {
              const transactions = visible.history.filter(
                (doc) => doc.kind === "transaction",
              );
              if (
                !transactions.some((doc) =>
                  archived.has(decodePortfolioTransaction(doc).accountKey),
                )
              ) {
                const valuations = visible.history
                  .filter((doc) => doc.kind === "valuation")
                  .map(decodePortfolioValuation);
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
                quote,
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
              { ...quote, historicalRates },
              { view: "overview" },
            ),
          );
        }
        case "positions": {
          const projection = active
            ? (visible ?? (await positionsProjection(ctx, active))).projection
            : emptyProjection();
          return JSON.stringify(
            valuePortfolioPublication(named(projection), quote, {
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
              ? valuePortfolioPublication(named(model.projection), quote, {
                  view: "holdingDetail",
                  positionKey: model.positionKey,
                })
              : null,
          );
        }
        case "assetClassDetail": {
          if (!args.assetClass)
            throw new Error("Asset class detail requires assetClass");
          const model = active
            ? (visible ??
              (await assetClassProjection(ctx, active, args.assetClass)))
            : null;
          const projection = model?.projection ?? emptyProjection();
          if (model && args.timelinePolicy === "legacySpot") {
            const facts = model.history.filter(
              (doc) => doc.assetClass === args.assetClass,
            );
            const declarations = facts
              .filter((doc) => doc.kind === "source_snapshot")
              .map(decodeSourceSnapshot);
            const asset = projection.assetClasses.find(
              (asset) => asset.assetClass === args.assetClass,
            );
            if (asset && declarations.length) {
              const holdings = eligibleSnapshots(
                facts
                  .filter((doc) => doc.kind === "holding")
                  .map(decodePortfolioHolding),
              );
              const points = new Map(
                asset.timeline.map((point) => [point.snapshotDate, point]),
              );
              const rate =
                quote.status === "unavailable" ? undefined : Number(quote.rate);
              visitDeclaredHoldings(
                holdings,
                declarations,
                archived,
                (date, rows) => {
                  const point = points.get(date);
                  if (!point) return;

                  // Keep one unrounded pair per date for the asset chart and XIRR.
                  const { invested, current } = legacyTotals(rows, rate);
                  point.displayAmounts = [["INR", invested, current]];
                },
              );
            }
          }

          const detail = valuePortfolioPublication(named(projection), quote, {
            view: "assetClassDetail",
            assetClass: args.assetClass,
          });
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
    const { invested, current, profit } = legacyTotals(rows, rate);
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

  visitDeclaredHoldings(holdings, declarations, archived, (date, rows) => {
    byDate.set(date, point(date, rows));
  });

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

function legacyTotals(rows: LegacyAmount[], rate: number | undefined) {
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

  return { invested, current, profit };
}

function visitDeclaredHoldings(
  holdings: HoldingFact[],
  declarations: SourceSnapshotFact[],
  archived: ReadonlySet<string>,
  visit: (date: string, rows: LegacyAmount[]) => void,
) {
  const first = firstVisibleDeclaration(declarations, archived);
  if (!first) return;

  const visibleDates = new Set(
    [...holdings, ...declarations]
      .filter((fact) => !archived.has(fact.accountKey))
      .map((fact) => fact.snapshotDate),
  );
  holdingsTimeline(holdings, declarations, [], archived, (date, current) => {
    if (date >= first && visibleDates.has(date))
      visit(
        date,
        current.map((fact) => fact.row),
      );
  });
}

function firstVisibleDeclaration(
  declarations: SourceSnapshotFact[],
  archived: ReadonlySet<string>,
) {
  return declarations
    .filter((fact) => !archived.has(fact.accountKey))
    .map((fact) => fact.snapshotDate)
    .sort()[0];
}
