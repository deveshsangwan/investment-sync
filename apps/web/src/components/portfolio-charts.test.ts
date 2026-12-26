import { createChartScene } from "@tanstack/charts";
import { describe, expect, it } from "vitest";
import {
  buildTimelineDefinition,
  compactInr,
  prepareAllocation,
  prepareTimeline,
  timelineOutcomeColor,
} from "./portfolio-charts";

const timelineInput = [
  { snapshotDate: "2026-01-31", currentValue: "1200", investedAmount: "1000" },
  { snapshotDate: "2026-02-28", currentValue: null, investedAmount: "1100" },
  { snapshotDate: "2026-03-31", currentValue: 1400, investedAmount: "" },
  { snapshotDate: "2026-04-30", currentValue: "oops", investedAmount: 1200 },
  { snapshotDate: "2026-05-31", currentValue: 1600, investedAmount: 1300 },
];

const allocationInput = [
  { assetClass: "mutual_fund", currentValue: "5000", weight: "50" },
  { assetClass: "us_equity", currentValue: 0, weight: "0" },
  { assetClass: "fixed_deposit", currentValue: "3000", weight: 30 },
  { assetClass: "gold", currentValue: -100, weight: 5 },
  { assetClass: "nps", currentValue: "2000", weight: null },
];

describe("timeline preparation", () => {
  const rows = prepareTimeline(timelineInput);

  it("drops only unusable current values and keeps input order", () => {
    expect(rows.map((row) => row.currentValue)).toEqual([1200, 1400, 1600]);
  });

  it("keys rows by snapshot date rather than filtered position", () => {
    expect(rows.map((row) => row.key)).toEqual([
      "2026-01-31",
      "2026-03-31",
      "2026-05-31",
    ]);
  });

  it("keeps source lineage and per-row invested semantics", () => {
    expect(rows[0]?.origin).toBe(timelineInput[0]);
    expect(rows.map((row) => row.investedAmount)).toEqual([
      1000,
      undefined,
      1300,
    ]);
  });

  it("derives a stable key from Date inputs too", () => {
    const date = new Date("2026-06-30T00:00:00.000Z");
    const [row] = prepareTimeline([{ snapshotDate: date, currentValue: 1 }]);
    expect(row?.key).toBe("2026-06-30T00:00:00.000Z");
  });
});

describe("allocation preparation", () => {
  const rows = prepareAllocation(allocationInput);

  it("drops non-positive and invalid values, preserving order and labels", () => {
    expect(rows.map((row) => row.assetClass)).toEqual([
      "mutual_fund",
      "fixed_deposit",
      "nps",
    ]);
    expect(rows[0]?.label).toBe("Mutual funds");
  });

  it("preserves the weights of visible assets", () => {
    expect(rows.map((row) => row.weight)).toEqual([50, 30, undefined]);
  });
});

describe("compact INR axis ticks", () => {
  it("scales across the Indian numbering thresholds", () => {
    expect(compactInr(940)).toBe("₹940");
    expect(compactInr(12000)).toBe("₹12k");
    expect(compactInr(-30000000)).toBe("−₹3Cr");
  });

  it("keeps fractional ticks distinct instead of rounding them together", () => {
    expect(compactInr(225000)).toBe("₹2.25L");
    expect(compactInr(250000)).toBe("₹2.5L");
  });
});

describe("DOM-free chart scenes", () => {
  it("plots only the available current and invested amounts", () => {
    const rows = prepareTimeline(timelineInput);
    const definition = buildTimelineDefinition(rows, {
      currentLabel: "Current value",
      investedLabel: "Invested",
      hasInvested: true,
    });
    const scene = createChartScene(definition, { width: 640, height: 264 });

    // Three current values and two invested amounts survive filtering.
    expect(scene.points).toHaveLength(5);
    for (const point of scene.points) {
      expect(Number.isFinite(point.x)).toBe(true);
      expect(Number.isFinite(point.y)).toBe(true);
    }
  });

  it("spaces snapshots by elapsed time rather than by position", () => {
    const rows = prepareTimeline([
      { snapshotDate: "2026-01-01", currentValue: 100 },
      { snapshotDate: "2026-01-11", currentValue: 110 },
      { snapshotDate: "2026-04-11", currentValue: 120 },
    ]);
    const scene = createChartScene(
      buildTimelineDefinition(rows, {
        currentLabel: "Current value",
        investedLabel: "Invested",
        hasInvested: false,
      }),
      { width: 640, height: 264 },
    );
    const [first, second, third] = scene.points.map((point) => point.x);

    expect(scene.points).toHaveLength(3);
    expect(Number(third) - Number(second)).toBeCloseTo(
      9 * (Number(second) - Number(first)),
      3,
    );
  });
});

describe("timeline outcome color", () => {
  it("uses invested capital, even when portfolio value has risen", () => {
    const rows = prepareTimeline([
      { snapshotDate: "2026-01-01", currentValue: 100, investedAmount: 90 },
      { snapshotDate: "2026-02-01", currentValue: 200, investedAmount: 220 },
    ]);
    expect(timelineOutcomeColor(rows)).toBe("hsl(var(--negative))");
  });

  it("uses the latest dated snapshot even when input is unordered", () => {
    const rows = prepareTimeline([
      { snapshotDate: "2026-02-01", currentValue: 200, investedAmount: 180 },
      { snapshotDate: "2026-01-01", currentValue: 100, investedAmount: 110 },
    ]);
    expect(timelineOutcomeColor(rows)).toBe("hsl(var(--positive))");
  });

  it.each([undefined, 200])(
    "stays neutral for missing capital or equal values",
    (investedAmount) => {
      expect(
        timelineOutcomeColor(
          prepareTimeline([
            { snapshotDate: "2026-02-01", currentValue: 200, investedAmount },
          ]),
        ),
      ).toBe("hsl(var(--chart-1))");
    },
  );
});
