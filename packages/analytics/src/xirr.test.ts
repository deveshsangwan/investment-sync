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

  it("rejects fractional cancellations across multiple dates", () => {
    const flows = [0.1, 0.2, -0.3].flatMap((amount) => [
      { date: new Date("2025-01-01"), amount },
      { date: new Date("2026-01-01"), amount: -amount },
    ]);
    expect(xirr(flows)).toBeUndefined();
    expect(xirr(flows.reverse())).toBeUndefined();
  });

  it.each([1e-12, 1, 1e9])(
    "preserves a genuine 10 percent return at scale %s",
    (scale) => {
      expect(
        xirr([
          { date: new Date("2025-01-01"), amount: -scale },
          { date: new Date("2026-01-01"), amount: 1.1 * scale },
        ]),
      ).toBeCloseTo(0.1, 7);
    },
  );

  it("does not report a near-zero maximum as a root without a sign change", () => {
    expect(
      xirr([
        { date: new Date("2025-01-01"), amount: -100000 },
        { date: new Date("2026-01-01"), amount: 300000 },
        { date: new Date("2027-01-01"), amount: -225000.01 },
      ]),
    ).toBeUndefined();
  });

  it("rejects a small Newton step near a positive minimum", () => {
    expect(
      xirr([
        { date: new Date("2025-01-01"), amount: 195364.04 },
        { date: new Date("2026-01-01"), amount: -586180.52 },
        { date: new Date("2027-01-01"), amount: 439701.7 },
      ]),
    ).toBeUndefined();
  });

  it("annualizes a one-day gain despite the small slope at the root", () => {
    const rate = xirr([
      { date: new Date("2025-01-01"), amount: -100 },
      { date: new Date("2025-01-02"), amount: 105 },
    ]);

    expect(rate).toBeCloseTo(1.05 ** 365 - 1, 4);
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
