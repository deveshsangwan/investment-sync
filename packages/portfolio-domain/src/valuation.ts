import {
  resolveAssetClassXirr,
  resolveHoldingXirr,
  summarizePerformance,
  summarizePortfolio,
  xirrByAssetClass,
  type ResolvedXirr,
} from "@investment-sync/analytics";
import type { AssetClass, Currency } from "@investment-sync/importers";
import { npsDetailsSchema } from "@investment-sync/importers/nps-details";
import {
  FinancialDecimal,
  decimalToDisplayNumber,
  roundDisplay,
} from "./numeric";
import { compareText } from "./ordering";
import { nativeTotals } from "./sourceSnapshots";
import type {
  HoldingFact,
  NativeTimelinePoint,
  NativeTotal,
  PortfolioProjection,
  PositionProjection,
  TransactionFact,
  ValuationQuote,
} from "./types";

export type PortfolioViewSelection =
  | { view: "all" }
  | { view: "overview" }
  | { view: "positions" }
  | { view: "summary" }
  | { view: "holdingDetail"; positionKey: string }
  | { view: "assetClassDetail"; assetClass: AssetClass };

export function valuePortfolioPublication(
  projection: PortfolioProjection,
  quote: ValuationQuote | undefined,
  selection: { view: "overview" },
): ReturnType<typeof portfolioOverview>;
export function valuePortfolioPublication(
  projection: PortfolioProjection,
  quote: ValuationQuote | undefined,
  selection: { view: "positions" },
): ReturnType<typeof portfolioPositions>;
export function valuePortfolioPublication(
  projection: PortfolioProjection,
  quote: ValuationQuote | undefined,
  selection: { view: "summary" },
): ReturnType<typeof portfolioSummary>;
export function valuePortfolioPublication(
  projection: PortfolioProjection,
  quote: ValuationQuote | undefined,
  selection: { view: "holdingDetail"; positionKey: string },
): ReturnType<typeof selectedHoldingDetail>;
export function valuePortfolioPublication(
  projection: PortfolioProjection,
  quote: ValuationQuote | undefined,
  selection: { view: "assetClassDetail"; assetClass: AssetClass },
): ReturnType<typeof assetClassDetail>;
export function valuePortfolioPublication(
  projection: PortfolioProjection,
  quote?: ValuationQuote,
  selection?: { view: "all" },
): ReturnType<typeof allViews>;
export function valuePortfolioPublication(
  projection: PortfolioProjection,
  quote: ValuationQuote = { status: "unavailable" },
  selection: PortfolioViewSelection = { view: "all" },
) {
  switch (selection.view) {
    case "overview":
      return portfolioOverview(projection, quote);
    case "positions":
      return portfolioPositions(projection, quote);
    case "summary":
      return portfolioSummary(projection, quote);
    case "holdingDetail":
      return selectedHoldingDetail(projection, quote, selection.positionKey);
    case "assetClassDetail":
      return assetClassDetail(projection, quote, selection.assetClass);
    case "all":
      return allViews(projection, quote);
  }
}

function allViews(projection: PortfolioProjection, quote: ValuationQuote) {
  return {
    overview: portfolioOverview(projection, quote),
    positions: portfolioPositions(projection, quote),
    holdingDetails: projection.positions.map((position) => {
      const currencies = [
        position.holding.row.currency,
        ...currentCurrencies(projection),
      ];
      const rate = requiredRate(currencies, quote);

      return holdingDetail(position, portfolioSummary(projection, quote), rate);
    }),
    assetClassDetails: projection.assetClasses.map((asset) =>
      assetClassDetail(projection, quote, asset.assetClass),
    ),
  };
}

interface UsdRate {
  value: number;
  legacySpot: boolean;
}

function requiredRate(
  currencies: Currency[],
  quote: ValuationQuote,
): UsdRate | undefined {
  if (!currencies.includes("USD")) return undefined;
  if (quote.status === "unavailable")
    throw new Error("USD/INR exchange rate is unavailable");

  const rate = decimalToDisplayNumber(quote.rate);
  if (rate <= 0) throw new Error("Invalid USD/INR exchange rate");

  return { value: rate, legacySpot: quote.timelinePolicy === "legacySpot" };
}

function currentPositions(projection: PortfolioProjection) {
  return projection.positions.filter(
    (position) => position.status === "current",
  );
}

function currentCurrencies(projection: PortfolioProjection) {
  return currentPositions(projection).map(
    (position) => position.holding.row.currency,
  );
}

function portfolioSummary(
  projection: PortfolioProjection,
  quote: ValuationQuote,
) {
  const currencies = currentCurrencies(projection);
  const rate = requiredRate(currencies, quote);

  return summaryValues(projection, quote, currencies, rate);
}

function summaryValues(
  projection: PortfolioProjection,
  quote: ValuationQuote,
  currencies: Currency[],
  rate?: UsdRate,
) {
  const exchangeRates =
    currencies.includes("USD") && quote.status !== "unavailable"
      ? [
          {
            base: "USD" as const,
            quote: "INR" as const,
            rate: rate?.value ?? 0,
            fetchedAt: quote.fetchedAt,
            provider: quote.provider,
            isStale: quote.status === "stale",
          },
        ]
      : [];

  return {
    ...summarizePortfolio(
      currentPositions(projection).map((position) =>
        performanceHolding(position.holding, rate),
      ),
    ),
    currency: "INR" as const,
    exchangeRates,
    asOfDate: projection.asOfDate,
  };
}

function portfolioPositions(
  projection: PortfolioProjection,
  quote: ValuationQuote,
) {
  const rate = requiredRate(
    projection.positions.map((position) => position.holding.row.currency),
    quote,
  );
  const holdings = (status: PositionProjection["status"]) =>
    projection.positions
      .filter((position) => position.status === status)
      .map((position) => publicHolding(position.holding, rate))
      .sort(byDateAndValue);

  return { current: holdings("current"), exited: holdings("exited") };
}

function portfolioOverview(
  projection: PortfolioProjection,
  quote: ValuationQuote,
) {
  const current = currentPositions(projection);
  const hasManualPolicies = current.some((position) =>
    isManualPolicy(position.holding),
  );
  const currencies = [
    ...currentCurrencies(projection),
    ...projection.cashFlows.map((fact) => fact.row.currency),
    ...projection.valuations.map((row) => row.currency),
  ];
  const rate = requiredRate(currencies, quote);
  const summary = summaryValues(projection, quote, currencies, rate);
  const performanceHoldings = current.map((position) =>
    performanceHolding(position.holding, rate),
  );
  const performance = {
    ...summarizePerformance({
      holdings: performanceHoldings,
      cashFlows: projection.cashFlows
        .filter((fact) => !fact.row.metadata.realizedSale)
        .map((fact) => performanceCashFlow(fact, rate)),
      valuations: projection.valuations.map((row) => ({
        date: new Date(row.valuationDate),
        investedAmount: convert(row.investedAmount, row.currency, rate),
        currentValue: convert(row.currentValue, row.currency, rate),
      })),
      asOfDate: new Date(projection.asOfDate ?? "1970-01-01"),
    }),
    byAssetClass: xirrByAssetClass({ holdings: performanceHoldings }),
    asOfDate: projection.asOfDate,
  };

  if (hasManualPolicies) {
    // Snapshot totals do not provide the payment dates required for an XIRR
    // covering the whole portfolio, even when another asset has cash flows.
    performance.xirr = undefined;
    performance.cagr = undefined;
    performance.dataQuality = "insufficient_data";
    performance.byAssetClass = performance.byAssetClass.map((asset) =>
      current.some(
        (position) =>
          position.holding.row.assetClass === asset.assetClass &&
          isManualPolicy(position.holding),
      )
        ? { ...asset, xirr: undefined, dataQuality: "insufficient_data" }
        : asset,
    );
  }

  const valuationDate = summary.exchangeRates.reduce(
    (latest, exchange) =>
      latest && latest > exchange.fetchedAt.slice(0, 10)
        ? latest
        : exchange.fetchedAt.slice(0, 10),
    summary.asOfDate,
  );
  const timelineMissingRateDates: string[] = [];
  const historicalTimeline = projection.timeline.flatMap((point) => {
    if (point.snapshotDate === valuationDate) return [];

    const hasUsd = point.totals.some(
      (total) =>
        total.currency === "USD" &&
        (Number(total.currentValue) !== 0 ||
          Number(total.investedAmount) !== 0),
    );
    const historical = quote.historicalRates?.[point.snapshotDate];
    const historicalRate =
      historical && historical.rateDate <= point.snapshotDate
        ? Number(historical.rate)
        : undefined;

    if (
      hasUsd &&
      (!historicalRate ||
        !Number.isFinite(historicalRate) ||
        historicalRate <= 0)
    ) {
      timelineMissingRateDates.push(point.snapshotDate);
      return [];
    }

    return [
      timelinePoint(point, historicalRate, projection.hasExplicitValuations),
    ];
  });
  const last = historicalTimeline.at(-1);
  let timeline = historicalTimeline;

  // The current quote belongs to its valuation date, never an older snapshot.
  if (valuationDate && (!last || valuationDate >= last.snapshotDate)) {
    timeline = [
      ...historicalTimeline,
      {
        snapshotDate: valuationDate,
        investedAmount: summary.investedAmount,
        currentValue: summary.currentValue,
        pnlAmount: summary.pnlAmount,
        currency: "INR" as const,
      },
    ];
  }

  return {
    holdings: current
      .map((position) => publicHolding(position.holding, rate))
      .sort(byDateAndValue),
    summary,
    performance,
    timeline: timelineMissingRateDates.length ? [] : timeline,
    ...(timelineMissingRateDates.length ? { timelineMissingRateDates } : {}),
  };
}

function selectedHoldingDetail(
  projection: PortfolioProjection,
  quote: ValuationQuote,
  positionKey: string,
) {
  const position = [
    ...projection.positions,
    ...(projection.detailPositions ?? []),
  ].find((candidate) => candidate.positionKey === positionKey);
  if (!position) return null;

  const rate = requiredRate(
    [position.holding.row.currency, ...currentCurrencies(projection)],
    quote,
  );

  return holdingDetail(position, portfolioSummary(projection, quote), rate);
}

function assetClassDetail(
  projection: PortfolioProjection,
  quote: ValuationQuote,
  assetClass: AssetClass,
) {
  const current = currentPositions(projection);
  const exited = projection.positions.filter(
    (position) => position.status === "exited",
  );
  const asset = projection.assetClasses.find(
    (candidate) => candidate.assetClass === assetClass,
  ) ?? { assetClass, totals: [], timeline: [] };
  const assetPositions = projection.positions.filter(
    (position) => position.holding.row.assetClass === assetClass,
  );
  const currencies = [
    ...currentCurrencies(projection),
    ...assetPositions.flatMap((position) => [
      position.holding.row.currency,
      ...position.history.map((fact) => fact.row.currency),
    ]),
    ...asset.timeline.flatMap((point) =>
      point.totals
        .filter(
          (total) =>
            total.investedAmount !== "0" ||
            total.currentValue !== "0" ||
            total.pnlAmount !== "0",
        )
        .map((total) => total.currency),
    ),
  ];
  const rate = requiredRate(currencies, quote);
  const summary = portfolioSummary(projection, quote);
  const selected = current.filter(
    (position) => position.holding.row.assetClass === asset.assetClass,
  );
  const converted = selected.map((position) => {
    const holding = publicHolding(position.holding, rate);
    const xirr = positionXirr(position, rate);
    return {
      ...holding,
      sourceXirr: sourceXirr(position.holding),
      xirr: xirr.xirr,
      xirrDataQuality: xirr.dataQuality,
    };
  });
  const holdings = [...converted].sort(
    (a, b) => b.currentValueInInr - a.currentValueInInr,
  );

  // SQL used display order for both totals and weighted returns. Accumulation
  // order can change the last digit when rounding a half-paisa or a rate.
  const legacySpot = quote.timelinePolicy === "legacySpot";
  const totals = legacySpot
    ? holdings.reduce(
        (sum, holding) => ({
          investedAmount: sum.investedAmount + holding.investedAmountInInr,
          currentValue: sum.currentValue + holding.currentValueInInr,
          pnlAmount: sum.pnlAmount + (holding.pnlAmountInInr ?? 0),
        }),
        { investedAmount: 0, currentValue: 0, pnlAmount: 0 },
      )
    : convertedTotals(
        nativeTotals(selected.map((position) => position.holding.row)),
        rate,
      );
  const valuations = asset.timeline.map((point) => ({
    date: new Date(point.snapshotDate),
    ...convertedTimelineAmounts(point, rate),
  }));
  const resolved = selected.some((position) => isManualPolicy(position.holding))
    ? { xirr: undefined, dataQuality: "insufficient_data" as const }
    : resolveAssetClassXirr({
        holdings: (legacySpot ? holdings : converted).map((holding) => ({
          assetClass: holding.assetClass,
          investedAmount: holding.investedAmountInInr,
          currentValue: holding.currentValueInInr,
          sourceXirr: holding.sourceXirr,
        })),
        valuations,
      });

  return {
    assetClass: asset.assetClass,
    holdings: holdings.map((holding) => ({
      ...holding,
      weightInAssetClass: percent(
        holding.currentValueInInr,
        totals.currentValue,
      ),
    })),
    summary: {
      investedAmount: roundDisplay(totals.investedAmount),
      currentValue: roundDisplay(totals.currentValue),
      pnlAmount: roundDisplay(totals.pnlAmount),
      pnlPercent: percent(totals.pnlAmount, totals.investedAmount),
      portfolioWeight: percent(totals.currentValue, summary.currentValue),
      holdingCount: selected.length,
      xirr: resolved.xirr,
      xirrDataQuality: resolved.dataQuality,
    },
    timeline: valuations.map((point) => ({
      snapshotDate: point.date.toISOString(),
      investedAmount: roundDisplay(point.investedAmount),
      currentValue: roundDisplay(point.currentValue),
    })),
    exitedHoldings: exited
      .filter(
        (position) => position.holding.row.assetClass === asset.assetClass,
      )
      .map((position) => ({
        ...publicHolding(position.holding, rate),
        sourceXirr: sourceXirr(position.holding),
      }))
      .sort((a, b) => compareText(b.snapshotDate, a.snapshotDate)),
  };
}

function holdingDetail(
  position: PositionProjection,
  summary: { currentValue: number; pnlAmount: number },
  rate?: UsdRate,
) {
  // Detail follows the latest raw snapshot, even when aggregate selection
  // excludes that snapshot from the current/exited position list.
  const latest = position.history.at(-1) ?? position.holding;
  const holding = publicHolding(latest, rate);
  const resolved = positionXirr({ ...position, holding: latest }, rate);

  return {
    positionKey: position.positionKey,
    holding: {
      ...holding,
      sourceXirr: sourceXirr(latest),
      xirr: resolved.xirr,
      xirrDataQuality: resolved.dataQuality,
      isCurrent:
        position.status === "current" &&
        latest.factKey === position.holding.factKey,
      portfolioWeight: percent(holding.currentValueInInr, summary.currentValue),
      pnlContribution: percent(holding.pnlAmountInInr ?? 0, summary.pnlAmount),
    },
    history: position.history.map((fact) => {
      const {
        isin: _isin,
        exchange: _exchange,
        ...point
      } = publicHolding(fact, rate);
      return {
        ...point,
        id: fact.provenance.legacyId ?? fact.factKey,
        pnlAmountInInr: point.pnlAmountInInr ?? 0,
      };
    }),
    npsDetails:
      npsDetailsSchema.safeParse(latest.row.metadata.npsDetails).data ?? null,
    sales: position.transactions.flatMap((fact) => {
      const sale = fact.row.metadata.realizedSale;
      if (!sale) return [];

      return [
        {
          id: fact.occurrenceKey,
          saleDate: fact.row.tradeDate,
          quantity: fact.row.quantity ?? null,
          proceeds: fact.row.amount,
          currency: fact.row.currency,
          ...sale,
        },
      ];
    }),
    transactions: position.transactions.map((fact) => ({
      id: fact.occurrenceKey,
      tradeDate: fact.row.tradeDate,
      type: fact.row.type,
      quantity: fact.row.quantity ?? null,
      price: fact.row.price ?? null,
      amount: fact.row.amount,
      currency: fact.row.currency,
      notes:
        typeof fact.row.metadata.notes === "string"
          ? fact.row.metadata.notes
          : null,
    })),
  };
}

function positionXirr(
  position: PositionProjection,
  rate: UsdRate | undefined,
): ResolvedXirr {
  if (isManualPolicy(position.holding)) {
    return { dataQuality: "insufficient_data" };
  }

  const history = position.history;
  const transactions = position.transactions;

  return resolveHoldingXirr({
    cashFlows: transactions
      .filter((fact) => !fact.row.metadata.realizedSale)
      .map((fact) => performanceCashFlow(fact, rate)),
    terminalValue: convert(
      position.holding.row.currentValue,
      position.holding.row.currency,
      rate,
    ),
    asOfDate: new Date(position.holding.snapshotDate),
    sourceXirr: sourceXirr(position.holding),
    valuations: history.map((fact) => ({
      date: new Date(fact.snapshotDate),
      investedAmount: convert(fact.row.investedAmount, fact.row.currency, rate),
      currentValue: convert(fact.row.currentValue, fact.row.currency, rate),
    })),
  });
}

function isManualPolicy(fact: HoldingFact): boolean {
  return Boolean(
    (fact.row.policyId || fact.row.metadata.manualPolicyUpdate === true) &&
    fact.row.sourceType === "manual_snapshot",
  );
}

function publicHolding(fact: HoldingFact, rate?: UsdRate) {
  const { row } = fact;
  return {
    ...(row.policyId ? { manualPolicyId: row.policyId } : {}),
    id: fact.positionKey,
    accountId: fact.accountKey,
    instrumentId: fact.instrumentKey,
    snapshotDate: fact.snapshotDate,
    quantity: row.quantity ?? null,
    investedAmount: row.investedAmount,
    currentValue: row.currentValue,
    pnlAmount: row.pnlAmount ?? null,
    pnlPercent: row.pnlPercent === undefined ? null : String(row.pnlPercent),
    currency: row.currency,
    assetClass: row.assetClass,
    sourceSheet: row.source.group,
    accountName: row.accountName,
    provider: row.provider,
    instrumentName: row.instrumentName,
    symbol: row.symbol ?? null,
    isin: row.isin ?? null,
    exchange:
      typeof row.metadata.exchange === "string" ? row.metadata.exchange : null,
    currentValueInInr: convert(row.currentValue, row.currency, rate),
    investedAmountInInr: convert(row.investedAmount, row.currency, rate),
    pnlAmountInInr:
      row.pnlAmount === undefined
        ? null
        : convert(row.pnlAmount, row.currency, rate),
  };
}

function performanceHolding(fact: HoldingFact, rate?: UsdRate) {
  return {
    assetClass: fact.row.assetClass,
    investedAmount: convert(fact.row.investedAmount, fact.row.currency, rate),
    currentValue: convert(fact.row.currentValue, fact.row.currency, rate),
    sourceXirr: sourceXirr(fact),
  };
}

function performanceCashFlow(fact: TransactionFact, rate?: UsdRate) {
  return {
    date: new Date(fact.row.tradeDate),
    amount: convert(fact.row.amount, fact.row.currency, rate),
    type: fact.row.type,
  };
}

function sourceXirr(fact: HoldingFact): number | undefined {
  const value = fact.row.metadata.xirr;
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function convert(value: string, currency: Currency, rate?: UsdRate): number {
  if (currency === "INR") return decimalToDisplayNumber(value);
  if (currency === "USD" && rate)
    return rate.legacySpot
      ? Number(value) * rate.value
      : new FinancialDecimal(value).times(rate.value).toNumber();

  return 0;
}

function convertedTotals(totals: NativeTotal[], rate?: UsdRate) {
  return totals.reduce(
    (sum, total) => ({
      investedAmount:
        sum.investedAmount +
        convert(total.investedAmount, total.currency, rate),
      currentValue:
        sum.currentValue + convert(total.currentValue, total.currency, rate),
      pnlAmount: sum.pnlAmount + convert(total.pnlAmount, total.currency, rate),
    }),
    { investedAmount: 0, currentValue: 0, pnlAmount: 0 },
  );
}

function timelinePoint(
  point: NativeTimelinePoint,
  rate: number | undefined,
  hasPnl: boolean,
) {
  // Keep multiplication and summation exact until the final paise rounding.
  const totals = point.totals.reduce(
    (sum, total) => {
      const multiplier =
        total.currency === "INR"
          ? 1
          : total.currency === "USD"
            ? (rate ?? 0)
            : 0;

      return {
        investedAmount: sum.investedAmount.plus(
          new FinancialDecimal(total.investedAmount).times(multiplier),
        ),
        currentValue: sum.currentValue.plus(
          new FinancialDecimal(total.currentValue).times(multiplier),
        ),
      };
    },
    {
      investedAmount: new FinancialDecimal(0),
      currentValue: new FinancialDecimal(0),
    },
  );

  return {
    snapshotDate: point.snapshotDate,
    investedAmount: totals.investedAmount
      .toDecimalPlaces(2, FinancialDecimal.ROUND_HALF_UP)
      .toNumber(),
    currentValue: totals.currentValue
      .toDecimalPlaces(2, FinancialDecimal.ROUND_HALF_UP)
      .toNumber(),
    ...(hasPnl
      ? {
          pnlAmount: totals.currentValue
            .minus(totals.investedAmount)
            .toDecimalPlaces(2, FinancialDecimal.ROUND_HALF_UP)
            .toNumber(),
        }
      : {}),
    currency: "INR" as const,
  };
}

function convertedTimelineAmounts(point: NativeTimelinePoint, rate?: UsdRate) {
  if (!point.displayAmounts) return convertedTotals(point.totals, rate);

  const convertAmount = (amount: number, currency: Currency) =>
    currency === "INR"
      ? amount
      : currency === "USD" && rate
        ? amount * rate.value
        : 0;

  return point.displayAmounts.reduce(
    (totals, [currency, investedAmount, currentValue]) => ({
      investedAmount:
        totals.investedAmount + convertAmount(investedAmount, currency),
      currentValue: totals.currentValue + convertAmount(currentValue, currency),
      pnlAmount: 0,
    }),
    { investedAmount: 0, currentValue: 0, pnlAmount: 0 },
  );
}

function percent(value: number, total: number): number {
  return total === 0 ? 0 : roundDisplay((value / total) * 100);
}

function byDateAndValue(
  left: { snapshotDate: string; currentValueInInr: number },
  right: { snapshotDate: string; currentValueInInr: number },
): number {
  return (
    compareText(right.snapshotDate, left.snapshotDate) ||
    right.currentValueInInr - left.currentValueInInr
  );
}

export type PortfolioViews = ReturnType<typeof valuePortfolioPublication>;
export type PublicHolding = PortfolioViews["positions"]["current"][number];
