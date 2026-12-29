import { describe, expect, it } from "vitest";
import {
  normalizedImportRowSchema,
  type NormalizedTransactionRow,
} from "./types";

const sale: NormalizedTransactionRow = {
  kind: "transaction",
  sourceType: "vested_drivewealth_xlsx",
  accountName: "US Stocks",
  provider: "Vested",
  instrumentName: "ABC",
  assetClass: "us_stock",
  currency: "USD",
  tradeDate: "2026-01-01",
  type: "sell",
  amount: 125,
  metadata: {
    sourceSheet: "Breakdown",
    realizedSale: { costBasis: "100", realizedPnl: "25" },
  },
};

describe("normalized realized sale metadata", () => {
  it("retains extension metadata when the acquisition date is absent", () => {
    expect(normalizedImportRowSchema.parse(sale)).toEqual(sale);
  });

  it("checks calendar validity for supplied acquisition dates", () => {
    const result = normalizedImportRowSchema.safeParse({
      ...sale,
      metadata: {
        realizedSale: {
          ...sale.metadata.realizedSale,
          acquisitionDate: "2025-02-29",
        },
      },
    });

    expect(result.success).toBe(false);
  });
});
