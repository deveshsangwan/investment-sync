"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useAmountFormatters, useAmountsVisibility } from "./amounts";
import { areaY, defineChart, lineY } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { pie, polar, radialArc } from "@tanstack/charts/polar";
import { Chart } from "@tanstack/charts/react";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { formatDate, formatInr, formatPercent, labelize } from "../lib/format";
import { cn } from "../lib/utils";

type ChartValue = string | number | null | undefined;

type TimelinePoint = {
  snapshotDate: string | Date;
  currentValue: ChartValue;
  investedAmount?: ChartValue;
};

type AllocationPoint = {
  assetClass: string;
  currentValue: ChartValue;
  weight: ChartValue;
};

/** One timeline datum that survived filtering, keyed by its snapshot date. */
export type TimelineRow = {
  key: string;
  /** Epoch milliseconds, so gaps between snapshots keep their real length. */
  time: number;
  currentValue: number;
  investedAmount?: number;
  origin: TimelinePoint;
};

/** One allocation slice that survived filtering, keyed by its asset class. */
export type AllocationRow = {
  assetClass: string;
  label: string;
  currentValue: number;
  weight?: number;
  color: string;
  origin: AllocationPoint;
};

const investedColor = "hsl(var(--chart-6))";

const allocationColors = [
  "hsl(var(--chart-1))",
  "hsl(var(--chart-2))",
  "hsl(var(--chart-3))",
  "hsl(var(--chart-4))",
  "hsl(var(--chart-5))",
  "hsl(var(--chart-6))",
];

// Two decimals keep neighbouring ticks such as 2.25L and 2.5L distinct.
const compactNumber = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 2,
});

// 264px surface plus the 24px legend row is the original 288px footprint.
const timelineChartHeight = 264;
// Recharts drew a 2 degree wedge gap; radians here.
const allocationGapAngle = (2 * Math.PI) / 180;

export function PortfolioTimelineChart({
  data,
  className,
  currentLabel = "Current value",
  investedLabel = "Invested",
  showInvested = true,
}: {
  data: TimelinePoint[];
  className?: string;
  currentLabel?: string;
  investedLabel?: string;
  showInvested?: boolean;
}) {
  const { isHidden } = useAmountsVisibility();
  const rows = useMemo(() => prepareTimeline(data), [data]);
  const currentColor = timelineOutcomeColor(rows);
  const hasInvested =
    showInvested && rows.some((row) => row.investedAmount !== undefined);

  const definition = useMemo(
    () =>
      buildTimelineDefinition(rows, {
        currentLabel,
        investedLabel,
        hasInvested,
        currentColor,
      }),
    [rows, hasInvested, currentLabel, investedLabel, currentColor],
  );

  if (isHidden) {
    return (
      <div
        className={cn(
          "grid h-72 place-items-center text-sm text-muted-foreground",
          className,
        )}
      >
        Amounts hidden
      </div>
    );
  }

  return (
    <div className={cn("flex w-full flex-col", className)}>
      <div
        className="mb-2 flex flex-wrap justify-end gap-4 text-xs text-muted-foreground"
        aria-hidden="true"
      >
        <span className="inline-flex items-center gap-2">
          <span
            className="h-0.5 w-5"
            style={{ backgroundColor: currentColor }}
          />
          {currentLabel}
        </span>
        {hasInvested ? (
          <span className="inline-flex items-center gap-2">
            <span
              className="w-5 border-t-2 border-dashed"
              style={{ borderColor: investedColor }}
            />
            {investedLabel}
          </span>
        ) : null}
      </div>
      <Chart
        definition={definition}
        height={timelineChartHeight}
        ariaLabel={`${currentLabel}${hasInvested ? ` and ${investedLabel.toLowerCase()}` : ""} over time`}
      />
    </div>
  );
}

export function AllocationDonutChart({ data }: { data: AllocationPoint[] }) {
  const { formatInr } = useAmountFormatters();
  const rows = useMemo(() => prepareAllocation(data), [data]);

  return (
    <div className="space-y-5">
      {[...rows]
        .sort((left, right) => right.currentValue - left.currentValue)
        .map((item) => (
          <Link
            key={item.assetClass}
            href={`/dashboard/asset-class/${encodeURIComponent(item.assetClass)}`}
            className="group block rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex items-center justify-between gap-4 text-sm">
              <span>{item.label}</span>
              <span className="number text-muted-foreground">
                {formatPercent(item.weight)}
              </span>
            </div>
            <div
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
              aria-hidden="true"
            >
              <div
                className="h-full rounded-full bg-foreground/70 group-hover:bg-foreground transition-colors"
                style={{
                  width: `${Math.max(0, Math.min(100, item.weight ?? 0))}%`,
                }}
              />
            </div>
            <p className="number mt-2 text-xs text-muted-foreground">
              {formatInr(item.currentValue)}
            </p>
          </Link>
        ))}
    </div>
  );
}

/** Drops points with no usable current value, keeping input order and lineage. */
export function prepareTimeline(data: TimelinePoint[]): TimelineRow[] {
  return data.flatMap((point) => {
    const currentValue = numberValue(point.currentValue);
    if (currentValue === undefined) return [];
    return [
      {
        key: timelineKey(point.snapshotDate),
        time: new Date(point.snapshotDate).getTime(),
        currentValue,
        investedAmount: numberValue(point.investedAmount),
        origin: point,
      },
    ];
  });
}

/** Drops slices with no positive current value, keeping input order and lineage. */
export function prepareAllocation(data: AllocationPoint[]): AllocationRow[] {
  return data.flatMap((item, index) => {
    const currentValue = numberValue(item.currentValue);
    if (currentValue === undefined || currentValue <= 0) return [];
    return [
      {
        assetClass: item.assetClass,
        label: labelize(item.assetClass),
        currentValue,
        weight: numberValue(item.weight),
        // Keyed to the source index so filtering cannot shift palette colors.
        color:
          allocationColors[index % allocationColors.length] ??
          "hsl(var(--chart-1))",
        origin: item,
      },
    ];
  });
}

/** Complete timeline definition; memoize it against exactly these arguments. */
export function buildTimelineDefinition(
  rows: TimelineRow[],
  {
    currentLabel,
    investedLabel,
    hasInvested,
    currentColor = "hsl(var(--chart-1))",
  }: {
    currentLabel: string;
    investedLabel: string;
    hasInvested: boolean;
    currentColor?: string;
  },
) {
  // Empty invested rows render no second series; populated rows keep null gaps.
  const investedRows = hasInvested ? rows : [];
  const times = rows.map((row) => row.time);
  const firstTime = Math.min(...times);
  const lastTime = Math.max(...times);

  return defineChart({
    marks: [
      decorative(
        areaY(rows, {
          x: "time",
          y: "currentValue",
          key: "key",
          color: () => currentLabel,
          fill: "url(#timeline-area)",
          fillOpacity: 1,
        }),
      ),
      lineY(rows, {
        x: "time",
        y: "currentValue",
        key: "key",
        color: () => currentLabel,
        strokeWidth: 2.5,
      }),
      lineY(investedRows, {
        x: "time",
        y: "investedAmount",
        key: "key",
        color: () => investedLabel,
        strokeWidth: 1.8,
        strokeDasharray: "5 5",
      }),
    ],
    x: {
      scale: scaleLinear,
      axis: {
        line: false,
        ticks: {
          size: 0,
          padding: 10,
          values: times,
          format: (time: number) =>
            formatDate(new Date(time).toISOString().slice(0, 10)),
        },
        tickLabels: {
          thin: { minGap: 16, priority: "ends" },
          // Edge labels grow inwards, clear of the value axis and the panel.
          anchor: ({ value }) =>
            value === firstTime
              ? "start"
              : value === lastTime
                ? "end"
                : "middle",
        },
      },
    },
    y: {
      scale: scaleLinear,
      nice: true,
      grid: true,
      axis: { line: false, ticks: { size: 0, format: compactInr } },
    },
    color: {
      domain: [currentLabel, investedLabel],
      range: [currentColor, investedColor],
    },
    gradients: [
      {
        id: "timeline-area",
        x1: 0,
        y1: 0,
        x2: 0,
        y2: 1,
        stops: [
          { offset: 0.05, color: currentColor, opacity: 0.18 },
          { offset: 0.95, color: currentColor, opacity: 0.02 },
        ],
      },
    ],
    focus: "group-x",
    tooltip: {
      use: tooltip,
      items: [
        {
          channel: "x",
          text: (point) =>
            formatDate(new Date(point.xValue).toISOString().slice(0, 10)),
        },
        { channel: "y", text: (point) => formatInr(point.yValue) },
        "group",
      ],
    },
  });
}

/** Complete donut definition; memoize it against exactly these rows. */
export function buildAllocationDefinition(rows: AllocationRow[]) {
  const slices = pie(rows, {
    value: "currentValue",
    gapAngle: allocationGapAngle,
  });
  return defineChart({
    marks: [
      polar({
        inset: 4,
        radiusRatio: 0.86,
        marks: [
          radialArc(slices, {
            key: "assetClass",
            // `z` is what populates point.group; without it the tooltip drops
            // its automatic asset-class title even though color is set.
            z: "label",
            color: "label",
            // 62% / 86% of the Recharts outer radius.
            innerRadius: ({ radius }) => radius * 0.72,
            stroke: "hsl(var(--card))",
            strokeWidth: 3,
          }),
        ],
      }),
    ],
    color: {
      domain: rows.map((row) => row.label),
      range: rows.map((row) => row.color),
    },
    tooltip: {
      use: tooltip,
      items: [
        { id: "value", text: (point) => formatInr(point.datum.currentValue) },
        { id: "weight", text: (point) => formatPercent(point.datum.weight) },
      ],
    },
  });
}

/** Stable across filtering because it never reads a filtered-array index. */
function timelineKey(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function numberValue(value: ChartValue): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function compactInr(value: number): string {
  const magnitude = Math.abs(value);
  const sign = value < 0 ? "−" : "";
  const [divisor, suffix] =
    magnitude >= 10000000
      ? [10000000, "Cr"]
      : magnitude >= 100000
        ? [100000, "L"]
        : magnitude >= 1000
          ? [1000, "k"]
          : [1, ""];

  return `${sign}₹${compactNumber.format(magnitude / divisor)}${suffix}`;
}

export function timelineOutcomeColor(rows: TimelineRow[]) {
  const latest = rows.reduce<TimelineRow | undefined>(
    (result, row) =>
      !result ||
      new Date(row.origin.snapshotDate) > new Date(result.origin.snapshotDate)
        ? row
        : result,
    undefined,
  );

  if (!latest || latest.investedAmount === undefined)
    return "hsl(var(--chart-1))";

  if (latest.currentValue > latest.investedAmount)
    return "hsl(var(--positive))";
  if (latest.currentValue < latest.investedAmount)
    return "hsl(var(--negative))";

  return "hsl(var(--chart-1))";
}
