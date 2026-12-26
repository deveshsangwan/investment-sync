import { describe, expect, it } from "vitest";
import { describeSnapshotDates } from "./snapshot-dates";

describe("describeSnapshotDates", () => {
  it("gives one date when every holding shares it", () => {
    expect(
      describeSnapshotDates([
        {
          snapshotDate: "2026-12-22",
          accountId: "US Stocks",
          accountName: "US Stocks",
        },
        { snapshotDate: "2026-12-22", accountId: "NPS", accountName: "NPS" },
      ]),
    ).toBe("as of 22 Dec 2026");
  });

  it("names the account holding the oldest values", () => {
    expect(
      describeSnapshotDates([
        {
          snapshotDate: "2026-12-22",
          accountId: "US Stocks",
          accountName: "US Stocks",
        },
        { snapshotDate: "2026-12-08", accountId: "NPS", accountName: "NPS" },
      ]),
    ).toBe("updated 22 Dec 2026, oldest values from 08 Dec 2026 (NPS)");
  });

  it("counts accounts when several share the oldest date", () => {
    expect(
      describeSnapshotDates([
        {
          snapshotDate: "2026-12-22",
          accountId: "US Stocks",
          accountName: "US Stocks",
        },
        { snapshotDate: "2026-12-08", accountId: "NPS", accountName: "NPS" },
        {
          snapshotDate: "2026-12-08",
          accountId: "Mutual Funds",
          accountName: "Mutual Funds",
        },
      ]),
    ).toBe("updated 22 Dec 2026, oldest values from 08 Dec 2026 (2 accounts)");
  });

  it("counts distinct accounts with matching display names once each", () => {
    expect(
      describeSnapshotDates([
        { snapshotDate: "2026-12-22", accountId: "a", accountName: "Stocks" },
        { snapshotDate: "2026-12-08", accountId: "b", accountName: "Savings" },
        { snapshotDate: "2026-12-08", accountId: "b", accountName: "Savings" },
        { snapshotDate: "2026-12-08", accountId: "c", accountName: "Savings" },
      ]),
    ).toContain("(2 accounts)");
  });

  it("handles an empty list", () => {
    expect(describeSnapshotDates([])).toBe("date unavailable");
  });
});
