import { vestedWorkbook } from "./vested-fixtures";
import { describe, expect, it } from "vitest";
import { parseExactImportFile, parseImportFile } from "./index";

const lots = [
  [
    "FAKE",
    "2025-03-10",
    "2024-01-01",
    "1.25",
    "25.125",
    "10.0625",
    "15.0625",
    "sale-1",
    "lot-1",
  ],
  [
    "FAKE",
    "2025-03-10",
    "2024-02-01",
    "0.75",
    "15.075",
    "9.0375",
    "6.0375",
    "sale-1",
    "lot-2",
  ],
];
const totals = [
  ["FAKE", "2", "40.2", "19.1", "21.1"],
  ["Total", "2", "40.2", "19.1", "21.1"],
];

describe("Vested realized lots", () => {
  it("imports breakdown once and reconciles summary with exact reported lot values", () => {
    const file = vestedWorkbook({ sales: lots, summary: totals });
    const result = parseExactImportFile(file);
    expect(result.parserVersion).toBe("vested-drivewealth-v5-decimal-v1");
    expect(result.warnings).toEqual([]);
    expect(result.rows).toHaveLength(4);
    expect(result.rows[1]).toMatchObject({
      kind: "transaction",
      tradeDate: "2025-03-10",
      amount: "25.125",
      quantity: "1.25",
      metadata: {
        realizedSale: {
          acquisitionDate: "2024-01-01",
          costBasis: "10.0625",
          realizedPnl: "15.0625",
          executionId: "sale-1",
          lotId: "lot-1",
        },
      },
    });
    expect(parseImportFile(file).rows[1]).toMatchObject({
      amount: 25.125,
      metadata: { realizedSale: { costBasis: "10.0625" } },
    });
  });

  it("keeps unrealized-only exports compatible", () => {
    expect(parseExactImportFile(vestedWorkbook()).rows).toHaveLength(2);
    expect(parseExactImportFile(vestedWorkbook()).warnings).toEqual([]);
  });

  it("warns when summary reconciliation is unavailable", () => {
    expect(
      parseExactImportFile(vestedWorkbook({ sales: lots })).warnings,
    ).toEqual([
      "Vested realized summary is absent; sale totals could not be reconciled.",
    ]);
  });

  it("rejects mismatched or summary-only nonzero sales", () => {
    expect(() =>
      parseExactImportFile(
        vestedWorkbook({
          sales: lots,
          summary: [["FAKE", 2, 400, 19.1, 21.1]],
        }),
      ),
    ).toThrow(/does not reconcile/);
    expect(() =>
      parseExactImportFile(vestedWorkbook({ summary: totals })),
    ).toThrow(/does not reconcile/);
    expect(
      parseExactImportFile(vestedWorkbook({ summary: [["Total", 0, 0, 0, 0]] }))
        .rows,
    ).toHaveLength(2);
  });

  it.each([3, 4, 5, 6])(
    "rejects missing required realized money or quantity in column %s",
    (column) => {
      const sale = [...(lots[0] ?? [])];
      sale[column] = "";
      expect(() =>
        parseExactImportFile(vestedWorkbook({ sales: [sale] })),
      ).toThrow(/missing or has invalid/);
    },
  );

  it("rejects invalid sale and acquisition dates", () => {
    for (const column of [1, 2]) {
      const sale = [...(lots[0] ?? [])];
      sale[column] = "bad date";
      expect(() =>
        parseExactImportFile(vestedWorkbook({ sales: [sale] })),
      ).toThrow(/Invalid Vested/);
    }
  });
});

describe("Vested report evidence", () => {
  it.each([
    { sales: [["", "2026-03-15", "", 1, 100, 80, 20]] },
    { summary: [[" ", 1, 100, 80, 20]] },
  ])("rejects populated rows without a security: %j", (input) => {
    expect(() => parseExactImportFile(vestedWorkbook(input))).toThrow(
      /Security is required/,
    );
  });

  it("accepts empty rows and formatted amounts in both realized sheets", () => {
    const file = vestedWorkbook({
      sales: [
        [],
        [
          "ABC",
          "29-Feb-2024",
          "January 1, 2024",
          2,
          "$1,234.50",
          "1,250",
          "($15.50)",
        ],
      ],
      summary: [[" "], ["ABC", 2, 1234.5, 1250, -15.5]],
    });

    expect(parseExactImportFile(file).rows[1]).toMatchObject({
      amount: "1234.5",
      tradeDate: "2024-02-29",
      metadata: {
        realizedSale: { acquisitionDate: "2024-01-01", realizedPnl: "-15.5" },
      },
    });
  });

  it.each(["1,2,3", "1(2)3", "12%", "₹123", "1 2 3"])(
    "rejects a malformed realized amount %s",
    (amount) => {
      const file = vestedWorkbook({
        sales: [["ABC", "2026-03-15", "", 1, amount, 80, 20]],
      });
      expect(() => parseExactImportFile(file)).toThrow(/invalid proceeds/);
    },
  );

  it("rejects malformed summary amounts even if stripping punctuation would reconcile", () => {
    const file = vestedWorkbook({
      sales: [["ABC", "2026-03-15", "", 1, 123, 80, 43]],
      summary: [["ABC", 1, "1,2,3", 80, 43]],
    });
    expect(() => parseExactImportFile(file)).toThrow(/invalid proceeds/);
  });

  it.each([
    ["31-Feb-2026", "2024-01-01", "sale"],
    ["2026-03-15", "February 29, 2025", "acquisition"],
  ])("rejects rollover dates %s / %s", (sale, purchase, label) => {
    const file = vestedWorkbook({
      sales: [["ABC", sale, purchase, 1, 100, 80, 20]],
    });
    expect(() => parseExactImportFile(file)).toThrow(
      `Invalid Vested ${label} date`,
    );
  });

  it.each(["ABC", "Total"])(
    "rejects a single cent of summary-only activity for %s",
    (symbol) => {
      const file = vestedWorkbook({
        summary: [[symbol, 0, "0.01", 0, "0.01"]],
      });
      expect(() => parseExactImportFile(file)).toThrow(/does not reconcile/);
    },
  );

  it("keeps the one-cent rounding tolerance for actual lots", () => {
    const file = vestedWorkbook({
      sales: lots,
      summary: [["FAKE", 2, "40.21", "19.1", "21.11"]],
    });
    expect(parseExactImportFile(file).warnings).toEqual([]);
  });

  it("rejects a mismatched unrealized share total despite matching monetary totals", () => {
    const file = vestedWorkbook({
      holdings: [
        ["FAKE", 1, 100, 120],
        ["Total", 1000, 100, 120],
      ],
    });
    expect(() => parseExactImportFile(file)).toThrow(
      /Quantity Total does not reconcile/,
    );
  });

  it.each(["", "0.2"])(
    "retains optional and fractional share quantities: %s",
    (quantity) => {
      const file = vestedWorkbook({
        holdings: [
          ["ABC", "0.1", 50, 60],
          ["XYZ", quantity, 50, 60],
          ["Total", "0.3", 100, 120],
        ],
      });
      expect(parseExactImportFile(file).rows).toHaveLength(3);
    },
  );
});
