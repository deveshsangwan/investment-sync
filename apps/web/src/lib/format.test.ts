import { describe, expect, it } from "vitest";
import {
  formatCount,
  formatCurrency,
  labelize,
  formatFileSize,
  formatPercent,
  formatQuantity,
  formatUnitPrice,
  npsSchemeLabel,
  sourceLabel,
} from "./format";

describe("portfolio formatting", () => {
  it("keeps whole-dollar rounding and rupee grouping", () => {
    expect(formatCurrency(123456.78, "USD")).toBe("$123,457");
    expect(formatCurrency(123456.78)).toBe("₹1,23,457");
  });

  it("renders free-form provider names as text even when they name object properties", () => {
    expect(labelize("__proto__").trim()).toBe("Proto");
    expect(labelize("constructor")).toBe("Constructor");
    expect(labelize("us_stock")).toBe("US stocks");
  });

  it("formats financial precision without source-data noise", () => {
    expect(formatPercent(48.81)).toBe("48.81%");
    expect(formatQuantity("1233.9500000000")).toBe("1,233.95");
  });

  it("pluralizes counts and groups large ones", () => {
    expect(formatCount(1, "row")).toBe("1 row");
    expect(formatCount(0, "row")).toBe("0 rows");
    expect(formatCount(110000, "row")).toBe("1,10,000 rows");
  });

  it("states file sizes in the same unit as the upload limit", () => {
    expect(formatFileSize(0)).toBe("0 KiB");
    expect(formatFileSize(120)).toBe("1 KiB");
    expect(formatFileSize(512 * 1024)).toBe("512 KiB");
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe("1.5 MiB");
  });

  it("keeps NAV precision on unit prices", () => {
    expect(formatUnitPrice(43.2178)).toBe("₹43.2178");
    expect(formatUnitPrice(410, "USD")).toBe("$410.00");
  });

  it("uses human labels for import sources", () => {
    expect(sourceLabel("tickertape_stock_csv")).toBe("Tickertape stocks");
    expect(sourceLabel("nps_csv")).toBe("NPS statement");
    expect(sourceLabel("unknown_source")).toBe("Unknown Source");
  });

  it("labels known and unknown NPS schemes", () => {
    expect(npsSchemeLabel("E")).toBe("Scheme E · Equity");
    expect(npsSchemeLabel("X")).toBe("Scheme X");
  });
});
