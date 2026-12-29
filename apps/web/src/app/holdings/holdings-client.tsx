"use client";

import { SelectField as FilterSelect } from "@/components/ui/select-field";

import { useAmountFormatters } from "@/components/amounts";

import { EmptyPortfolio } from "@/components/dashboard-states";
import { ImportStatementButton } from "@/components/import-statement-button";
import { InstrumentIdentity } from "@/components/instrument-identity";
import { api } from "@investment-sync/backend/api";
import type { FunctionReturnType } from "convex/server";
import { useCachedQuery } from "@/app/query-cache-provider";
import {
  BriefcaseBusiness,
  ChevronDown,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import {
  EmptyState,
  Outcome,
  PageHeader,
  PageShell,
  PortfolioContentSkeleton,
  ReturnValue,
} from "@/components/portfolio-ui";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  formatAsOfDate,
  formatDate,
  labelize,
  numberOrUndefined,
} from "@/lib/format";
import { ConvexSessionGate } from "../convex-provider";
import { ConvexQueryBoundary } from "@/components/convex-query-boundary";

import {
  useHoldingsNavigation,
  type PositionStatus,
  type SortKey,
} from "@/components/holdings-navigation";

type Positions = FunctionReturnType<typeof api.portfolio.positions>;
type Position = Positions["current" | "exited"][number] & { isExited: boolean };

const controlClass =
  "h-11 rounded-[8px] border border-input bg-card px-3 text-sm text-foreground outline-hidden transition-colors hover:border-primary/40 focus:border-primary";

export function HoldingsClient() {
  return (
    <PageShell>
      <PageHeader
        title="Holdings"
        action={<ImportStatementButton inHeader />}
      />
      <ConvexSessionGate
        loading={<PortfolioContentSkeleton variant="holdings" />}
      >
        <ConvexQueryBoundary
          title="Holdings couldn't be loaded"
          description="The saved portfolio is unchanged. Try loading the positions again."
        >
          <HoldingsData />
        </ConvexQueryBoundary>
      </ConvexSessionGate>
    </PageShell>
  );
}

function HoldingsData() {
  const { formatInr } = useAmountFormatters();
  const positions = useCachedQuery(api.portfolio.positions);
  const { savedView, saveView, isReturningToHoldings } =
    useHoldingsNavigation();
  const initialView = isReturningToHoldings ? savedView : null;
  const [search, setSearch] = useState(initialView?.search ?? "");
  const [assetClass, setAssetClass] = useState(
    initialView?.assetClass ?? "all",
  );
  const [account, setAccount] = useState(initialView?.account ?? "all");
  const [currency, setCurrency] = useState(initialView?.currency ?? "all");
  const [status, setStatus] = useState<PositionStatus>(
    initialView?.status ?? "current",
  );
  const [sort, setSort] = useState<SortKey>(initialView?.sort ?? "value");

  const hasRestoredScroll = useRef(false);

  useLayoutEffect(() => {
    if (!positions || !initialView || hasRestoredScroll.current) return;

    const restoreScroll = () =>
      window.scrollTo({ top: initialView.scrollY, behavior: "instant" });
    restoreScroll();
    const frame = requestAnimationFrame(() => {
      restoreScroll();
      hasRestoredScroll.current = true;
    });

    return () => cancelAnimationFrame(frame);
  }, [positions, initialView]);

  const rememberView = () =>
    saveView({
      search,
      assetClass,
      account,
      currency,
      status,
      sort,
      scrollY: window.scrollY,
    });

  const allPositions: Position[] = [
    ...(positions?.current.map((item) => ({
      ...item,
      isExited: false,
    })) ?? []),
    ...(positions?.exited.map((item) => ({
      ...item,
      isExited: true,
    })) ?? []),
  ];
  const filters = {
    assetClasses: unique(allPositions.map((item) => item.assetClass)),
    accounts: accountOptions(allPositions),
    currencies: unique(allPositions.map((item) => item.currency)),
  };
  const normalizedSearch = search.trim().toLowerCase();
  const visiblePositions = allPositions
    .filter((item) => {
      if (status === "current" && item.isExited) return false;
      if (status === "exited" && !item.isExited) return false;
      if (assetClass !== "all" && item.assetClass !== assetClass) return false;
      if (account !== "all" && item.accountId !== account) return false;
      if (currency !== "all" && item.currency !== currency) return false;
      if (!normalizedSearch) return true;
      return [
        item.symbol,
        item.instrumentName,
        item.accountName,
        item.provider,
      ].some((value) => value?.toLowerCase().includes(normalizedSearch));
    })
    .sort((left, right) => comparePositions(left, right, sort));

  const resetFilters = () => {
    setSearch("");
    setAssetClass("all");
    setAccount("all");
    setCurrency("all");
    setSort("value");
  };

  if (!positions) return <PortfolioContentSkeleton variant="holdings" />;

  if (allPositions.length === 0) return <EmptyPortfolio />;

  const hasNothingHeld = status === "current" && positions.current.length === 0;

  return (
    <>
      <section className="mb-6 flex flex-col gap-4 border-b border-border/80 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">
            {status === "exited"
              ? "Exited positions"
              : status === "all"
                ? "Current value (excludes exited positions)"
                : "Current value"}
          </p>
          <p className="number mt-1 text-lg font-semibold">
            {status === "exited"
              ? positions.exited.length
              : formatInr(
                  positions.current.reduce(
                    (total, item) => total + item.currentValueInInr,
                    0,
                  ),
                )}
          </p>
        </div>
        <SegmentedControl
          legend="Position status"
          className="sm:min-w-96"
          value={status}
          onChange={setStatus}
          options={[
            {
              value: "current",
              label: `Current ${positions.current.length}`,
            },
            {
              value: "exited",
              label: `Exited ${positions.exited.length}`,
              disabled: positions.exited.length === 0,
            },
            { value: "all", label: `All ${allPositions.length}` },
          ]}
        />
      </section>

      <Card className="mb-5 border-0 bg-transparent shadow-none">
        <CardContent className="p-0">
          <div className="grid grid-cols-[minmax(0,1fr)_145px] gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Search
              </span>
              <span className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  className={`${controlClass} w-full pl-9`}
                  type="search"
                  placeholder="Name, symbol or account"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </span>
            </label>
            <FilterSelect
              label="Sort holdings"
              value={sort}
              onChange={(value) => setSort(value as SortKey)}
              options={[
                ["value", "Largest value"],
                ["pnl", "Largest gain"],
                ["return", "Best return"],
                ["name", "Name A-Z"],
              ]}
            />
          </div>
          <details className="mono-disclosure mt-3">
            <summary className="flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium">
              <SlidersHorizontal className="size-4" />
              Filters
              <span className="text-xs font-normal text-muted-foreground">
                {[
                  assetClass !== "all",
                  account !== "all",
                  currency !== "all",
                ].filter(Boolean).length || ""}
              </span>
              <ChevronDown className="ml-auto size-4" />
            </summary>
            <div className="grid gap-3 border-t py-4 sm:grid-cols-3">
              <FilterSelect
                label="Asset class"
                value={assetClass}
                onChange={setAssetClass}
                options={[
                  ["all", "All asset classes"],
                  ...filters.assetClasses.map<[string, string]>((value) => [
                    value,
                    labelize(value),
                  ]),
                ]}
              />
              <FilterSelect
                label="Account"
                value={account}
                onChange={setAccount}
                options={[["all", "All accounts"], ...filters.accounts]}
              />
              <FilterSelect
                label="Currency"
                value={currency}
                onChange={setCurrency}
                options={[
                  ["all", "All currencies"],
                  ...filters.currencies.map<[string, string]>((value) => [
                    value,
                    value,
                  ]),
                ]}
              />
            </div>
          </details>
        </CardContent>
      </Card>

      {status !== "current" && positions.exited.length > 0 && (
        <p className="mb-3 text-xs text-muted-foreground">
          Exited positions show their last recorded value and return. Sale
          proceeds may differ.
        </p>
      )}
      {visiblePositions.length === 0 ? (
        <EmptyState
          icon={BriefcaseBusiness}
          title={
            hasNothingHeld
              ? "No current holdings"
              : "No positions match these filters"
          }
          description={
            hasNothingHeld
              ? "Everything in this portfolio has been exited."
              : "Try a different search or clear the filters."
          }
          action={
            <Button
              variant="secondary"
              onClick={
                hasNothingHeld ? () => setStatus("exited") : resetFilters
              }
            >
              {hasNothingHeld ? "View exited" : "Clear filters"}
            </Button>
          }
        />
      ) : (
        <Card className="overflow-hidden border-x-0 rounded-none bg-transparent">
          <div className="hidden md:block">
            <Table className="mono-table">
              <TableHeader>
                <TableRow>
                  <TableHead>Holding</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead>
                    {status === "exited" ? "Last recorded value" : "Value"}
                  </TableHead>
                  <TableHead>P&amp;L</TableHead>
                  <TableHead>Return</TableHead>
                  <TableHead className="hidden lg:table-cell">As of</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visiblePositions.map((position) => (
                  <PositionTableRow
                    isMixed={status === "all"}
                    onOpen={rememberView}
                    key={`${position.id}-${position.isExited}`}
                    position={position}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="divide-y md:hidden">
            {visiblePositions.map((position) => (
              <PositionCard
                onOpen={rememberView}
                key={`${position.id}-${position.isExited}`}
                position={position}
              />
            ))}
          </div>
        </Card>
      )}
    </>
  );
}

function PositionTableRow({
  position,
  isMixed,
  onOpen,
}: {
  position: Position;
  isMixed: boolean;
  onOpen: () => void;
}) {
  const { formatInr } = useAmountFormatters();

  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-2">
          <Link
            className="min-w-0 max-w-56 lg:max-w-88 xl:max-w-md"
            href={`/dashboard/holdings/${encodeURIComponent(position.id)}`}
            onNavigate={onOpen}
          >
            <InstrumentIdentity
              name={position.instrumentName}
              symbol={position.symbol}
              isin={position.isin}
              exchange={position.exchange}
              assetClass={position.assetClass}
            />
          </Link>
          {position.isExited ? <Badge variant="secondary">Exited</Badge> : null}
        </div>
      </TableCell>
      <TableCell>
        <p>{position.accountName}</p>
        <p className="mt-1 whitespace-nowrap text-xs text-muted-foreground lg:hidden">
          {formatAsOfDate(position.snapshotDate)}
        </p>
      </TableCell>
      <TableCell className="number font-medium">
        {formatInr(position.currentValueInInr)}
        {isMixed && position.isExited && (
          <span className="mt-1 block text-xs font-normal text-muted-foreground">
            Last recorded value
          </span>
        )}
      </TableCell>
      <TableCell>
        <Outcome amount={position.pnlAmountInInr} />
      </TableCell>
      <TableCell>
        <ReturnValue value={numberOrUndefined(position.pnlPercent)} />
      </TableCell>
      <TableCell className="number hidden whitespace-nowrap text-muted-foreground lg:table-cell">
        {formatDate(position.snapshotDate)}
      </TableCell>
    </TableRow>
  );
}

function PositionCard({
  position,
  onOpen,
}: {
  position: Position;
  onOpen: () => void;
}) {
  const { formatInr } = useAmountFormatters();

  return (
    <Link
      href={`/dashboard/holdings/${encodeURIComponent(position.id)}`}
      onNavigate={onOpen}
      className="block py-4 transition-colors hover:bg-muted/35"
    >
      <div className="flex items-center justify-between gap-3">
        <InstrumentIdentity
          name={position.instrumentName}
          symbol={position.symbol}
          isin={position.isin}
          exchange={position.exchange}
          assetClass={position.assetClass}
        />
        <p className="number shrink-0 text-right font-semibold">
          {position.isExited && (
            <span className="block text-xs font-normal text-muted-foreground">
              Last recorded value
            </span>
          )}
          {formatInr(position.currentValueInInr)}
        </p>
      </div>
      {position.isExited ? (
        <Badge variant="secondary" className="mt-2">
          Exited
        </Badge>
      ) : null}
      <div className="mt-4 flex items-center justify-between text-sm">
        <span className="text-xs text-muted-foreground">
          {position.accountName}
          <br />
          {formatAsOfDate(position.snapshotDate)}
        </span>
        <span className="grid justify-items-end gap-1 text-xs">
          <Outcome amount={position.pnlAmountInInr} />
          <ReturnValue value={numberOrUndefined(position.pnlPercent)} />
        </span>
      </div>
    </Link>
  );
}

function comparePositions(left: Position, right: Position, sort: SortKey) {
  if (sort === "name") {
    return (left.symbol ?? left.instrumentName).localeCompare(
      right.symbol ?? right.instrumentName,
    );
  }
  if (sort === "pnl") {
    return Number(right.pnlAmountInInr ?? 0) - Number(left.pnlAmountInInr ?? 0);
  }
  if (sort === "return") {
    return (
      Number(right.pnlPercent ?? -Infinity) -
      Number(left.pnlPercent ?? -Infinity)
    );
  }
  return right.currentValueInInr - left.currentValueInInr;
}

function unique(values: string[]) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function accountOptions(positions: Position[]) {
  const accounts = new Map(
    positions.map(({ accountId, accountName }) => [accountId, accountName]),
  );
  const labels = new Set(["All accounts"]);

  return [...accounts]
    .sort(
      ([leftId, leftName], [rightId, rightName]) =>
        leftName.localeCompare(rightName) || leftId.localeCompare(rightId),
    )
    .map<[string, string]>(([id, name]) => {
      let label = name;
      let suffix = 2;
      while (labels.has(label)) label = `${name} (${suffix++})`;

      labels.add(label);
      return [id, label];
    });
}
