import { describe, expect, it } from "vitest";
import { summarizePerformance } from "./performance";
import { xirr } from "./xirr";

describe("xirr", () => {
  it("solves valid flows that need a non-default seed or fallback", () => {
    const rate = xirr(
      [
        { date: new Date("2020-01-01"), amount: -1000 },
        { date: new Date("2020-06-01"), amount: 2500 },
        { date: new Date("2021-01-01"), amount: -1600 },
        { date: new Date("2022-01-01"), amount: 450 },
      ],
      10,
    );

    expect(rate).toBeCloseTo(3.5807839563, 7);
  });

  it("does not annualize cash flows that net to zero at every date", () => {
    expect(
      xirr([
        { date: new Date("2025-01-01"), amount: -100 },
        { date: new Date("2026-01-01"), amount: 200 },
        { date: new Date("2025-01-01"), amount: 100 },
        { date: new Date("2026-01-01"), amount: -200 },
      ]),
    ).toBeUndefined();
  });

  it("keeps a genuine zero return when money was invested for a year", () => {
    expect(
      xirr([
        { date: new Date("2025-01-01"), amount: -100 },
        { date: new Date("2025-01-01"), amount: 10 },
        { date: new Date("2026-01-01"), amount: 90 },
      ]),
    ).toBeCloseTo(0, 7);
  });

  it("returns undefined for cash flows without both signs", () => {
    expect(
      xirr([
        { date: new Date("2026-01-01"), amount: 100 },
        { date: new Date("2026-02-01"), amount: 200 },
      ]),
    ).toBeUndefined();
    expect(
      xirr([
        { date: new Date("2026-01-01"), amount: -100 },
        { date: new Date("2026-02-01"), amount: -200 },
      ]),
    ).toBeUndefined();
  });
});

it.each([
  [undefined, "insufficient_data"],
  [12.5, "source_provided"],
] as const)(
  "falls back to %s for a same-day purchase and matching valuation",
  (sourceXirr, dataQuality) => {
    const asOfDate = new Date("2026-01-01");
    const summary = summarizePerformance({
      asOfDate,
      holdings: [
        {
          assetClass: "mutual_fund",
          investedAmount: 100,
          currentValue: 100,
          sourceXirr,
        },
      ],
      cashFlows: [{ date: asOfDate, amount: 100, type: "buy" }],
      valuations: [],
    });

    expect(summary.dataQuality).toBe(dataQuality);
    expect(summary).toHaveProperty("xirr", sourceXirr);
  },
);
