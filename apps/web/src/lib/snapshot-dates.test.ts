import { describe, expect, it } from "vitest";
import { describeSnapshotDates } from "./snapshot-dates";

describe("describeSnapshotDates", () => {
  it("gives one date when every holding shares it", () => {
    expect(
      describeSnapshotDates([
        { snapshotDate: "2026-12-22", accountName: "US Stocks" },
        { snapshotDate: "2026-12-22", accountName: "NPS" },
      ]),
    ).toBe("as of 22 Dec 2026");
  });

  it("names the account holding the oldest values", () => {
    expect(
      describeSnapshotDates([
        { snapshotDate: "2026-12-22", accountName: "US Stocks" },
        { snapshotDate: "2026-12-08", accountName: "NPS" },
      ]),
    ).toBe("updated 22 Dec 2026, oldest values from 08 Dec 2026 (NPS)");
  });

  it("counts accounts when several share the oldest date", () => {
    expect(
      describeSnapshotDates([
        { snapshotDate: "2026-12-22", accountName: "US Stocks" },
        { snapshotDate: "2026-12-08", accountName: "NPS" },
        { snapshotDate: "2026-12-08", accountName: "Mutual Funds" },
      ]),
    ).toBe("updated 22 Dec 2026, oldest values from 08 Dec 2026 (2 accounts)");
  });

  it("handles an empty list", () => {
    expect(describeSnapshotDates([])).toBe("date unavailable");
  });
});
