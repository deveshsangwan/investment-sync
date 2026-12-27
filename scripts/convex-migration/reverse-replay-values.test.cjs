const assert = require("node:assert/strict");
const test = require("node:test");
const {
  appendCommittedBatch,
  createRollbackFixture,
} = require("./rollback-fixtures.cjs");
const { buildReverseReplayPlan } = require("./reverse-replay.cjs");

for (const [currentValue, expectedPnl] of [
  ["120", "20"],
  ["100", "0"],
  ["80", "-20"],
  ["120.25", "20.25"],
  ["99.99995", "-0.0001"],
]) {
  test(`replay derives ${expectedPnl} P&L from a valuation of ${currentValue} against 100 invested`, () => {
    const fixture = createRollbackFixture();
    const valuation = {
      kind: "valuation",
      sourceType: "investment_portfolio_xlsx",
      valuationDate: "2026-01-04",
      currency: "INR",
      investedAmount: "100",
      currentValue,
      metadata: {},
      source: {
        group: "Investment Portfolio",
        completeness: "complete",
        granularity: "portfolio",
        priority: 0,
      },
      numericProvenance: {
        investedAmount: "xlsx_float64",
        currentValue: "xlsx_float64",
      },
    };

    appendCommittedBatch(
      fixture.targetSnapshot,
      "workbook",
      "household-old",
      "user-old",
      3,
      [valuation],
      Date.parse("2026-01-04T00:00:00Z"),
    );

    const { tables } = buildReverseReplayPlan(fixture);
    assert.equal(tables.portfolio_valuations[0].pnl_amount, expectedPnl);
  });
}
