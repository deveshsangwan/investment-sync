"use client";

import { useAmountFormatters } from "@/components/amounts";

import Link from "next/link";
import { DisplayAmount, Money } from "@/components/amounts";
import {
  AssetIcon,
  InstrumentIdentity,
} from "@/components/instrument-identity";
import {
  Activity,
  Info,
  ChevronDown,
  ChevronRight,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  CircleAlert,
  Database,
  Minus,
  TrendingUp,
} from "lucide-react";
import { EmptyPortfolio } from "@/components/dashboard-states";
import { ImportStatementButton } from "@/components/import-statement-button";
import {
  AllocationDonutChart,
  PortfolioTimelineChart,
} from "@/components/portfolio-charts";
import {
  EmptyState,
  Outcome,
  PageHeader,
  PageShell,
  PortfolioContentSkeleton,
  QualityBadge,
  SectionCard,
  StatRail,
  RailStat,
  toneClass,
  toneOf,
} from "@/components/portfolio-ui";
import { Button } from "@/components/ui/button";
import {
  formatDate,
  formatSignedPercent,
  formatPercent,
  labelize,
  numberOrUndefined,
  qualityLabel,
  sourceLabel,
} from "@/lib/format";
import type { DatedHolding } from "@/lib/snapshot-dates";
import { cn } from "@/lib/utils";
import { api } from "@investment-sync/backend/api";
import { useCachedQuery } from "@/app/query-cache-provider";
import { ConvexSessionGate } from "../convex-provider";
import { ConvexQueryBoundary } from "@/components/convex-query-boundary";

export function DashboardClient() {
  return (
    <PageShell>
      <DashboardHeader />
      <ConvexSessionGate loading={<PortfolioContentSkeleton />}>
        <ConvexQueryBoundary
          title="Portfolio overview is unavailable"
          description="We could not load your latest portfolio data. Your saved holdings have not changed."
        >
          <DashboardData />
        </ConvexQueryBoundary>
      </ConvexSessionGate>
    </PageShell>
  );
}

function DashboardData() {
  const { formatInr } = useAmountFormatters();
  const overview = useCachedQuery(api.portfolio.overview);

  if (!overview) return <PortfolioContentSkeleton />;

  const { holdings, performance, summary, timeline } = overview;

  if (holdings.length === 0) {
    return <EmptyPortfolio />;
  }

  const latestSnapshotDate = holdings.reduce<string | null>(
    (latest, holding) =>
      !latest || holding.snapshotDate > latest ? holding.snapshotDate : latest,
    null,
  );
  const holdingsDate = summary.asOfDate ?? latestSnapshotDate;
  const valuationDate = summary.exchangeRates.reduce(
    (latest, exchange) =>
      latest && latest > exchange.fetchedAt.slice(0, 10)
        ? latest
        : exchange.fetchedAt.slice(0, 10),
    holdingsDate,
  );
  const topHoldings = [...holdings]
    .sort((left, right) => right.currentValueInInr - left.currentValueInInr)
    .slice(0, 5);
  const hasUsableXirr =
    performance.xirr !== undefined && Number.isFinite(performance.xirr);

  return (
    <>
      <div className="space-y-8">
        <section
          aria-label="Portfolio summary"
          className="flex flex-col gap-8 border-b pb-8 xl:flex-row xl:items-end xl:justify-between"
        >
          <div className="min-w-0">
            <DisplayAmount
              value={summary.currentValue}
              className="text-4xl font-semibold tracking-tight sm:text-5xl"
            />
            <ValuationDates
              holdings={holdings}
              valuationDate={valuationDate}
              rates={summary.exchangeRates}
            />
          </div>
          <StatRail>
            <RailStat
              label="Invested"
              value={<Money value={summary.investedAmount} />}
            />
            <RailStat
              label="Gain or loss"
              value={<Money value={summary.pnlAmount} signed />}
              tone={toneOf(summary.pnlAmount)}
            />
            <RailStat
              label="Return"
              value={formatSignedPercent(performance.absoluteReturnPercent)}
              tone={toneOf(performance.absoluteReturnPercent)}
            />
            <RailStat
              label="XIRR"
              value={formatPercent(performance.xirr)}
              detail={qualityLabel(performance.dataQuality)}
            />
          </StatRail>
        </section>

        <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 rounded-2xl border bg-card p-5">
            <h2 className="mono-section-title mb-6">Value history</h2>
            {overview.timelineMissingRateDates?.length ? (
              <EmptyState
                icon={TrendingUp}
                title="Historical values are not available yet"
                description="Exchange rates for some dates are being retrieved. Your current portfolio totals remain available."
              />
            ) : timeline.length < 2 ? (
              <EmptyState
                icon={TrendingUp}
                title="Your history starts here"
                description="Import another dated snapshot to compare portfolio values."
              />
            ) : (
              <PortfolioTimelineChart data={timeline} />
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Values use the latest holdings known on each date and include
              deposits and withdrawals.
              {summary.exchangeRates.length > 0
                ? " Historical USD values use dated ECB reference rates, or the previous available working day's rate."
                : null}
            </p>
          </div>
          <div className="min-w-0 rounded-2xl border bg-card p-5">
            <h2 className="mono-section-title mb-6">Asset allocation</h2>
            <AllocationDonutChart data={summary.allocationByAssetClass} />
          </div>
        </section>

        <section>
          <h2 className="mono-section-title mb-4">Your investments</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {summary.allocationByAssetClass.map((item) => {
              const positions = holdings.filter(
                (holding) => holding.assetClass === item.assetClass,
              );
              const invested = positions.reduce(
                (total, holding) => total + holding.investedAmountInInr,
                0,
              );
              const gain = Number(item.currentValue) - invested;
              const rate = performance.byAssetClass.find(
                (asset) => asset.assetClass === item.assetClass,
              );

              return (
                <Link
                  key={item.assetClass}
                  className="mono-asset"
                  href={`/dashboard/asset-class/${encodeURIComponent(item.assetClass)}`}
                >
                  <div className="flex items-center gap-3 border-b px-5 py-4">
                    <AssetIcon assetClass={item.assetClass} />
                    <h3 className="flex-1 text-sm font-medium">
                      {labelize(item.assetClass)}
                    </h3>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </div>
                  <div className="p-5">
                    <p className="number text-[28px] font-semibold tracking-tight">
                      {formatInr(Number(item.currentValue))}
                    </p>
                    <dl className="mt-5 space-y-2.5 text-sm">
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">
                          {item.assetClass === "nps"
                            ? "Retirement holdings"
                            : item.assetClass === "mutual_fund"
                              ? "Funds invested in"
                              : "Holdings"}
                        </dt>
                        <dd className="number">{positions.length}</dd>
                      </div>
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">Invested</dt>
                        <dd className="number">{formatInr(invested)}</dd>
                      </div>
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">
                          {item.assetClass === "nps" ? "XIRR" : "Gain / loss"}
                        </dt>
                        <dd
                          className={cn(
                            "number",
                            item.assetClass !== "nps" &&
                              toneClass(toneOf(gain)),
                          )}
                        >
                          {item.assetClass === "nps" ? (
                            formatPercent(rate?.xirr)
                          ) : (
                            <Money value={gain} signed />
                          )}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="mono-section-title">Largest holdings</h2>
            <Button asChild size="sm" variant="ghost">
              <Link href="/holdings">
                View all <ArrowRight className="size-4" />
              </Link>
            </Button>
          </div>
          <ul className="divide-y border-y">
            {topHoldings.map((holding) => (
              <li key={holding.id}>
                <Link
                  href={`/dashboard/holdings/${encodeURIComponent(holding.id)}`}
                  className="flex items-center justify-between gap-4 rounded-lg py-4 transition-colors hover:bg-muted/40"
                >
                  <InstrumentIdentity
                    name={holding.instrumentName}
                    symbol={holding.symbol}
                    isin={holding.isin}
                    exchange={holding.exchange}
                    assetClass={holding.assetClass}
                  />
                  <div className="shrink-0 text-right">
                    <p className="number text-sm font-semibold">
                      {formatInr(holding.currentValueInInr)}
                    </p>
                    <Outcome
                      amount={holding.pnlAmountInInr}
                      percent={numberOrUndefined(holding.pnlPercent)}
                      className="mt-1 text-xs"
                    />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">
            Company marks are illustrative. Values are from imported records.
          </p>
        </section>

        <details className="mono-disclosure border-t pt-5">
          <summary className="flex min-h-11 items-center gap-3 text-sm font-medium">
            <Activity className="size-4 text-muted-foreground" />
            Return calculations and source details
            <ChevronDown className="ml-auto size-4" />
          </summary>
          <div className="pt-5">
            <section className="grid gap-4 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
              <SectionCard title="Data health">
                <div
                  className={cn(
                    "flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-start sm:justify-between",
                    hasUsableXirr
                      ? "border-primary/20 bg-accent/40"
                      : "border-warning/25 bg-warning/5",
                  )}
                >
                  <div className="flex items-start gap-3">
                    {hasUsableXirr ? (
                      <CheckCircle2
                        className="mt-0.5 size-5 shrink-0 text-positive"
                        aria-hidden="true"
                      />
                    ) : (
                      <CircleAlert
                        className="mt-0.5 size-5 shrink-0 text-warning"
                        aria-hidden="true"
                      />
                    )}
                    <div>
                      <p className="font-semibold">
                        {hasUsableXirr
                          ? "A portfolio XIRR is available"
                          : "XIRR needs more data"}
                      </p>
                      <p className="mt-1 text-sm leading-6 text-muted-foreground">
                        {xirrExplanation(performance.dataQuality)}
                      </p>
                    </div>
                  </div>
                  <QualityBadge value={qualityLabel(performance.dataQuality)} />
                </div>

                <dl className="mt-5 divide-y divide-border/70">
                  <HealthMetric
                    label="Portfolio XIRR"
                    explanation="Annual return that accounts for when money entered and left the portfolio."
                    value={<RateValue value={performance.xirr} />}
                  />
                  <HealthMetric
                    label="Source return coverage"
                    explanation="Share of portfolio value with a return supplied by its source file."
                    value={
                      <span className="number font-semibold">
                        {formatPercent(performance.sourceXirrCoveragePercent)}
                      </span>
                    }
                  />
                  <HealthMetric
                    label="Dated cash flows"
                    explanation="Deposits, withdrawals, purchases, and sales available for an exact XIRR."
                    value={
                      <span className="number font-semibold">
                        {performance.cashFlowCount.toLocaleString("en-IN")}
                      </span>
                    }
                  />
                </dl>
              </SectionCard>

              <SectionCard title="Performance by asset class">
                {performance.byAssetClass.length === 0 ? (
                  <EmptyState
                    icon={Activity}
                    title="Asset-class returns are unavailable"
                    description="Add source returns or dated cash flows to calculate them."
                  />
                ) : (
                  <ul className="divide-y divide-border/70">
                    {performance.byAssetClass.map((item) => (
                      <li
                        key={item.assetClass}
                        className="space-y-3 py-3 first:pt-0 last:pb-0"
                      >
                        <div className="flex items-start justify-between gap-4">
                          <div className="min-w-0">
                            <Link
                              className="truncate text-sm font-semibold text-foreground transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              href={`/dashboard/asset-class/${encodeURIComponent(item.assetClass)}`}
                            >
                              {labelize(item.assetClass)}
                            </Link>
                          </div>
                          <p className="number text-sm font-semibold">
                            {formatInr(item.currentValue)}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <span>XIRR</span>
                            <RateValue value={item.xirr} compact />
                          </div>
                          <QualityBadge
                            value={qualityLabel(item.dataQuality)}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
            </section>
            <div className="mt-5">
              <ConvexQueryBoundary
                title="Import history is unavailable"
                description="Your portfolio remains available while import history is reloaded."
                renderFallback={(_fallback, retry) => (
                  <ImportSummary
                    isLoading={false}
                    isError
                    sourceFileExpired={false}
                    onRetry={retry}
                  />
                )}
              >
                <LatestImportSummary />
              </ConvexQueryBoundary>
            </div>
          </div>
        </details>
      </div>
    </>
  );
}

function ValuationDates({
  holdings,
  valuationDate,
  rates,
}: {
  holdings: readonly DatedHolding[];
  valuationDate: string | null;
  rates: readonly { rate: number; fetchedAt: string; isStale: boolean }[];
}) {
  const accounts = new Map<
    string,
    { name: string; oldest: string; latest: string }
  >();

  for (const { accountId, accountName, snapshotDate } of holdings) {
    const account = accounts.get(accountId);

    if (!account) {
      accounts.set(accountId, {
        name: accountName,
        oldest: snapshotDate,
        latest: snapshotDate,
      });
      continue;
    }

    if (snapshotDate < account.oldest) account.oldest = snapshotDate;
    if (snapshotDate > account.latest) account.latest = snapshotDate;
  }

  const ordered = [...accounts.values()].sort((a, b) =>
    a.oldest.localeCompare(b.oldest),
  );
  const oldest = ordered[0]?.oldest;
  const hasOlder = oldest && valuationDate && oldest < valuationDate;
  const hasRange = ordered.some((account) => account.latest !== oldest);

  return (
    <div className="mt-3 text-muted-foreground">
      <p className="text-sm">
        Portfolio value ·{" "}
        {valuationDate ? formatDate(valuationDate) : "Date unavailable"}
      </p>
      {hasOlder || rates.length > 0 ? (
        <details className="mono-disclosure mt-1 text-xs">
          <summary className="flex min-h-9 cursor-pointer items-center gap-1.5 hover:text-foreground">
            <Info aria-hidden="true" className="size-3.5" />
            {hasOlder
              ? `${hasRange ? "Some holdings" : "Holdings"} are from ${formatDate(oldest)}`
              : "Valuation details"}
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </summary>
          <dl className="max-w-sm divide-y">
            {ordered.map((account, index) => (
              <div key={index} className="flex justify-between gap-4 py-2">
                <dt className="min-w-0 wrap-break-word text-foreground">
                  {account.name}
                </dt>
                <dd className="number text-right">
                  {formatDate(account.oldest)}
                  {account.latest !== account.oldest &&
                    ` – ${formatDate(account.latest)}`}
                </dd>
              </div>
            ))}
            {rates.map((rate) => (
              <div
                key={rate.fetchedAt}
                className="flex justify-between gap-4 py-2"
              >
                <dt className="text-foreground">
                  USD/INR{rate.isStale ? " (stale)" : ""}
                </dt>
                <dd className="number text-right">
                  {rate.rate} · {formatDate(rate.fetchedAt.slice(0, 10))}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
    </div>
  );
}

function LatestImportSummary() {
  const latestCommittedImport = useCachedQuery(api.imports.latestCommitted);

  return (
    <ImportSummary
      isLoading={latestCommittedImport === undefined}
      isError={false}
      source={latestCommittedImport?.sourceType ?? undefined}
      fileName={latestCommittedImport?.fileName}
      committedAt={latestCommittedImport?.committedAt}
      sourceFileExpired={
        latestCommittedImport ? !latestCommittedImport.fileAvailable : false
      }
    />
  );
}

function DashboardHeader() {
  return (
    <PageHeader title="Portfolio" action={<ImportStatementButton inHeader />} />
  );
}

function ImportSummary({
  isLoading,
  isError,
  source,
  fileName,
  committedAt,
  sourceFileExpired,
  onRetry,
}: {
  isLoading: boolean;
  isError: boolean;
  source?: string;
  fileName?: string;
  committedAt?: number | null;
  sourceFileExpired: boolean;
  onRetry?: () => void;
}) {
  const Icon = isError ? CircleAlert : committedAt ? CheckCircle2 : Database;

  return (
    <div className="flex items-start gap-3">
      <Icon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          isError
            ? "text-negative"
            : committedAt
              ? "text-positive"
              : "text-muted-foreground",
        )}
        aria-hidden="true"
      />
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted-foreground">
          Latest import
        </p>
        {isLoading ? (
          <p className="mt-1 text-sm font-semibold">Checking import history</p>
        ) : isError ? (
          <>
            <p className="mt-1 text-sm font-semibold">History unavailable</p>
            {onRetry ? (
              <Button
                className="mt-2"
                size="sm"
                variant="ghost"
                onClick={onRetry}
              >
                Try again
              </Button>
            ) : null}
          </>
        ) : committedAt ? (
          <>
            <p className="mt-1 text-sm font-semibold">
              {sourceLabel(source)} on{" "}
              <span className="number">{formatDate(committedAt)}</span>
            </p>
            {fileName ? (
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {fileName}
              </p>
            ) : null}
            {sourceFileExpired ? (
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                The source file expired; imported portfolio data is retained.
              </p>
            ) : null}
          </>
        ) : (
          <p className="mt-1 text-sm font-semibold">No imports yet</p>
        )}
      </div>
    </div>
  );
}

function HealthMetric({
  label,
  explanation,
  value,
}: {
  label: string;
  explanation: string;
  value: React.ReactNode;
}) {
  return (
    <div className="grid gap-3 py-4 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div>
        <dt className="text-sm font-semibold">{label}</dt>
        <p className="mt-1 max-w-xl text-xs leading-5 text-muted-foreground">
          {explanation}
        </p>
      </div>
      <dd className="sm:text-right">{value}</dd>
    </div>
  );
}

function RateValue({
  value,
  compact = false,
}: {
  value: number | undefined;
  compact?: boolean;
}) {
  if (value === undefined || !Number.isFinite(value)) {
    return (
      <span className="number font-semibold text-muted-foreground">N/A</span>
    );
  }

  const Icon = value > 0 ? ArrowUpRight : value < 0 ? ArrowDownRight : Minus;
  const label = value > 0 ? "Positive" : value < 0 ? "Negative" : "No change";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 font-semibold",
        value > 0 && "positive",
        value < 0 && "negative",
        compact ? "text-xs" : "text-sm",
      )}
      aria-label={`${label} ${formatPercent(value)}`}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      <span className="number">{formatPercent(value)}</span>
    </span>
  );
}

function xirrExplanation(dataQuality: string) {
  if (dataQuality === "exact") {
    return "Calculated from dated cash flows and the latest portfolio value.";
  }
  if (dataQuality === "source_provided") {
    return "Blended from returns supplied by portfolio source files.";
  }
  if (dataQuality === "estimated") {
    return "Estimated from valuation history because complete cash flows are unavailable.";
  }
  return "Add dated cash flows or more valuation history to calculate a portfolio XIRR.";
}
