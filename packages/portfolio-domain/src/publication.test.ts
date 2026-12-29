import { realizedSaleIdentity } from "@investment-sync/importers";
import { describe, expect, it } from "vitest";
import { adaptLegacyRow } from "@investment-sync/importers/exact-adapter";
import type {
  ExactNormalizedImportRow,
  NormalizedHoldingRow,
  NormalizedTransactionRow,
} from "@investment-sync/importers";
import {
  accountKey,
  buildPortfolioPublication,
  canonicalDecimal,
  decimalToDisplayNumber,
  sourceGroupKey,
  visibleAccountProjection,
  valuePortfolioPublication,
  type PortfolioFact,
  type PublicationInput,
} from "./index";

function holding(overrides: Partial<NormalizedHoldingRow> = {}) {
  return adaptLegacyRow({
    kind: "holding",
    sourceType: "tickertape_stock_csv",
    sourceDate: "2025-01-01",
    accountName: "Fake Stocks",
    provider: "Fake Broker",
    instrumentName: "ALPHA",
    symbol: "ALPHA",
    assetClass: "indian_stock",
    currency: "INR",
    investedAmount: 100,
    currentValue: 120,
    pnlAmount: 20,
    metadata: {},
    ...overrides,
  });
}

function transaction(overrides: Partial<NormalizedTransactionRow> = {}) {
  return adaptLegacyRow({
    kind: "transaction",
    sourceType: "tickertape_stock_csv",
    accountName: "Fake Stocks",
    provider: "Fake Broker",
    instrumentName: "ALPHA",
    symbol: "ALPHA",
    assetClass: "indian_stock",
    currency: "INR",
    tradeDate: "2024-01-01",
    type: "buy",
    amount: 100,
    metadata: {},
    ...overrides,
  });
}

function publish(
  rows: ExactNormalizedImportRow[],
  existingFacts: PortfolioFact[] = [],
  sequence = 1,
) {
  return buildPortfolioPublication({
    existingFacts,
    batch: {
      id: `fake-batch-${sequence}`,
      parserVersion: "fake-v1",
      sequence,
      fallbackDate: "2025-01-01",
      rows,
    },
  });
}

function manualPolicy(overrides: Partial<NormalizedHoldingRow> = {}) {
  const row = holding({
    policyId: "policy-one",
    sourceType: "manual_snapshot",
    accountName: "Bajaj Life",
    provider: "Bajaj Life",
    instrumentName: "Goal Assure",
    symbol: undefined,
    assetClass: "ulip",
    ...overrides,
  });

  return {
    ...row,
    source: {
      group: `manual-policy:${row.policyId}`,
      completeness: "partial" as const,
      granularity: "instrument" as const,
      priority: 0,
    },
  };
}

const quote = {
  status: "fresh" as const,
  rate: "80",
  fetchedAt: "2025-01-01T00:00:00.000Z",
  provider: "frankfurter" as const,
};

describe("portfolio publication", () => {
  it.each([
    [125, 25],
    [75, -25],
    [100, 0],
  ])(
    "reconciles overview and asset-class gains when source P&L is absent at %s",
    (currentValue, pnlAmount) => {
      const rows = [holding({ currentValue, pnlAmount: undefined })];
      const publication = publish(rows);
      const views = valuePortfolioPublication(publication.projection);

      expect(views.overview.summary).toMatchObject({
        pnlAmount,
        pnlPercent: pnlAmount,
      });
      expect(views.assetClassDetails[0]?.summary).toMatchObject({
        pnlAmount,
        pnlPercent: pnlAmount,
      });
      expect(publication.reconciliation.nativeTotals[0]?.pnlAmount).toBe(
        String(pnlAmount),
      );
      expect(publication.projection.timeline[0]?.totals[0]?.pnlAmount).toBe(
        String(pnlAmount),
      );
      expect(
        publication.projection.assetClasses[0]?.timeline[0]?.totals[0]
          ?.pnlAmount,
      ).toBe(String(pnlAmount));
      expect(publication.facts[0]?.row).not.toHaveProperty(
        "pnlAmount",
        expect.any(String),
      );
      expect(rows[0]?.kind === "holding" && rows[0].pnlAmount).toBeUndefined();
    },
  );

  it("reconciles missing and reported P&L after converting supported currencies", () => {
    const publication = publish([
      holding({ currentValue: 125, pnlAmount: undefined }),
      holding({
        symbol: "BETA",
        instrumentName: "BETA",
        currentValue: 75,
        pnlAmount: -25,
      }),
      holding({
        symbol: "USD",
        instrumentName: "USD",
        currency: "USD",
        investedAmount: 10,
        currentValue: 12.5,
        pnlAmount: undefined,
      }),
    ]);
    const views = valuePortfolioPublication(publication.projection, quote);

    expect(views.overview.summary).toMatchObject({
      investedAmount: 1000,
      currentValue: 1200,
      pnlAmount: 200,
      pnlPercent: 20,
    });
    expect(views.assetClassDetails[0]?.summary).toMatchObject({
      investedAmount: 1000,
      currentValue: 1200,
      pnlAmount: 200,
      pnlPercent: 20,
    });
    expect(
      publication.projection.totals.map((total) => total.pnlAmount),
    ).toEqual(["0", "2.5"]);
  });

  it("carries unrelated holdings across manual updates without backfilling or inferring payment dates", () => {
    const original = publish([
      holding({ sourceDate: "2024-01-01" }),
      transaction({ tradeDate: "2023-01-01" }),
    ]);
    expect(
      valuePortfolioPublication(original.projection).overview.performance
        .dataQuality,
    ).toBe("exact");
    const first = publish([manualPolicy()], original.facts, 2);
    const updated = publish(
      [
        manualPolicy({
          sourceDate: "2026-01-01",
          currentValue: 130,
          pnlAmount: 30,
        }),
      ],
      first.facts,
      3,
    );
    const result = valuePortfolioPublication(updated.projection);

    expect(result.positions.current).toHaveLength(2);
    expect(
      result.overview.timeline.map((point) => [
        point.snapshotDate,
        point.currentValue,
      ]),
    ).toEqual([
      ["2024-01-01", 120],
      ["2025-01-01", 240],
      ["2026-01-01", 250],
    ]);
    expect(result.overview.performance.xirr).toBeUndefined();
    expect(result.overview.performance.cagr).toBeUndefined();
    expect(result.overview.performance.dataQuality).toBe("insufficient_data");
    const ulip = result.assetClassDetails.find(
      (asset) => asset.assetClass === "ulip",
    );
    expect(ulip?.summary.xirr).toBeUndefined();
    expect(ulip?.summary.xirrDataQuality).toBe("insufficient_data");
    const detail = result.holdingDetails.find(
      (item) => item.holding.manualPolicyId,
    );
    expect(detail?.holding.xirr).toBeUndefined();
    expect(detail?.holding.xirrDataQuality).toBe("insufficient_data");
    expect(detail?.transactions).toEqual([]);
  });

  it("rebuilds every historical point from known holdings across accounts and currencies", () => {
    const result = valuePortfolioPublication(
      publish([
        holding({
          sourceDate: "2025-01-01",
          investedAmount: 80,
          currentValue: 100,
        }),
        holding({
          sourceDate: "2025-01-02",
          investedAmount: 90,
          currentValue: 120,
        }),
        holding({
          sourceDate: "2025-01-02",
          accountName: "Foreign",
          symbol: "USD",
          instrumentName: "USD",
          currency: "USD",
          investedAmount: 8,
          currentValue: 10,
        }),
        holding({
          sourceDate: "2025-01-03",
          symbol: "REPLACEMENT",
          instrumentName: "Replacement",
          investedAmount: 100,
          currentValue: 130,
        }),
        manualPolicy({
          sourceDate: "2025-01-04",
          investedAmount: 10,
          currentValue: 20,
        }),
        ...["2025-01-01", "2025-01-03"].map((valuationDate) =>
          adaptLegacyRow({
            kind: "valuation",
            sourceType: "investment_portfolio_xlsx",
            valuationDate,
            investedAmount: 9000,
            currentValue: 9999,
            currency: "INR",
            metadata: {},
          }),
        ),
      ]).projection,
      {
        ...quote,
        historicalRates: {
          "2025-01-02": { rate: "80", rateDate: "2025-01-02" },
          "2025-01-03": { rate: "80", rateDate: "2025-01-03" },
        },
      },
    ).overview;

    expect(
      result.timeline.map((point) => [
        point.snapshotDate,
        point.investedAmount,
        point.currentValue,
      ]),
    ).toEqual([
      ["2025-01-01", 80, 100],
      ["2025-01-02", 730, 920],
      ["2025-01-03", 740, 930],
      ["2025-01-04", 750, 950],
    ]);
    expect(result.timeline.at(-1)?.currentValue).toBe(
      result.summary.currentValue,
    );
  });

  it("reconciles the latest chart point with the dashboard after a manual policy update", () => {
    const original = publish([
      holding({
        sourceDate: "2026-11-01",
        investedAmount: 2202463,
        currentValue: 2490737.58,
      }),
      adaptLegacyRow({
        kind: "valuation",
        sourceType: "investment_portfolio_xlsx",
        valuationDate: "2026-11-01",
        investedAmount: 2083326,
        currentValue: 2244466,
        currency: "INR",
        metadata: {},
      }),
    ]);
    const updated = publish(
      [
        manualPolicy({
          sourceDate: "2026-11-13",
          investedAmount: 100000,
          currentValue: 130000,
        }),
      ],
      original.facts,
      2,
    );
    const { summary, timeline } = valuePortfolioPublication(
      updated.projection,
      undefined,
      { view: "overview" },
    );

    expect(summary).toMatchObject({
      investedAmount: 2302463,
      currentValue: 2620737.58,
    });
    expect(timeline.at(-1)).toMatchObject({
      snapshotDate: "2026-11-13",
      investedAmount: summary.investedAmount,
      currentValue: summary.currentValue,
      pnlAmount: summary.pnlAmount,
    });
    expect(timeline[0]).toMatchObject({
      snapshotDate: "2026-11-01",
      investedAmount: 2202463,
      currentValue: 2490737.58,
    });
  });

  it("rebuilds reported observation dates from known holdings without backfilling manual updates", () => {
    const valuation = (date: string, currentValue: number) =>
      adaptLegacyRow({
        kind: "valuation",
        sourceType: "investment_portfolio_xlsx",
        valuationDate: date,
        investedAmount: 1000,
        currentValue,
        currency: "INR",
        metadata: {},
      });
    const original = publish([
      holding({ sourceDate: "2024-12-01" }),
      valuation("2024-12-01", 1100),
      valuation("2025-02-01", 1300),
    ]);
    const first = publish([manualPolicy()], original.facts, 2);
    const updated = publish(
      [
        manualPolicy({
          sourceDate: "2025-03-01",
          currentValue: 130,
          pnlAmount: 30,
        }),
      ],
      first.facts,
      3,
    );

    expect(
      updated.projection.timeline.map((point) => [
        point.snapshotDate,
        point.totals[0]?.currentValue,
      ]),
    ).toEqual([
      ["2024-12-01", "120"],
      ["2025-01-01", "240"],
      ["2025-02-01", "240"],
      ["2025-03-01", "250"],
    ]);
    expect(
      valuePortfolioPublication(updated.projection).overview.timeline.map(
        (point) => [point.snapshotDate, point.currentValue],
      ),
    ).toEqual([
      ["2024-12-01", 120],
      ["2025-01-01", 240],
      ["2025-02-01", 240],
      ["2025-03-01", 250],
    ]);
  });

  it("applies backdated identity corrections without replacing newer values or immutable facts", () => {
    const original = publish([
      manualPolicy({ sourceDate: "2025-03-01", currentValue: 130 }),
    ]);
    const corrected = publish(
      [
        manualPolicy({
          sourceDate: "2025-01-15",
          provider: "HDFC Life",
          accountName: "HDFC Life",
          instrumentName: "Corrected name",
          currentValue: 125,
        }),
      ],
      original.facts,
      2,
    );
    const result = valuePortfolioPublication(corrected.projection);
    const correctedKey = accountKey({
      provider: "HDFC Life",
      accountName: "HDFC Life",
    });

    expect(result.positions.current).toHaveLength(1);
    expect(result.positions.current[0]).toMatchObject({
      accountId: correctedKey,
      accountName: "HDFC Life",
      provider: "HDFC Life",
      instrumentName: "Corrected name",
      currentValue: "130",
      snapshotDate: "2025-03-01",
    });
    expect(result.holdingDetails[0]?.holding).toMatchObject({
      accountId: correctedKey,
      accountName: "HDFC Life",
      provider: "HDFC Life",
      instrumentName: "Corrected name",
      currentValue: "130",
    });
    const history = corrected.projection.positions[0]?.history;
    expect(history).toHaveLength(2);
    for (const fact of history ?? []) {
      expect(fact.accountKey).toBe(correctedKey);
      expect(fact.sourceGroupKey).toBe(sourceGroupKey(fact.row));
    }
    expect(
      visibleAccountProjection(corrected.projection, new Set([correctedKey]))
        .positions,
    ).toEqual([]);
    expect(corrected.identifiedFacts[0]).toEqual(original.identifiedFacts[0]);
    expect(corrected.facts[0]).toEqual(original.facts[0]);
    expect(corrected.facts[0]?.row).toMatchObject({
      provider: "Bajaj Life",
      instrumentName: "Goal Assure",
    });
  });

  it("hashes canonical immutable inputs, including metadata and provenance", () => {
    const first = publish([
      holding({ metadata: { note: "first", nested: { a: 1, b: 2 } } }),
    ]);
    const reordered = publish([
      holding({ metadata: { nested: { b: 2, a: 1 }, note: "first" } }),
    ]);
    const changedMetadata = publish([
      holding({ metadata: { note: "second", nested: { a: 1, b: 2 } } }),
    ]);
    const changedValue = publish([
      holding({
        currentValue: 121,
        metadata: { note: "first", nested: { a: 1, b: 2 } },
      }),
    ]);
    const changedProvenance = buildPortfolioPublication({
      existingFacts: first.facts.map((fact) => ({
        ...fact,
        provenance: { ...fact.provenance, parserVersion: "fake-v2" },
      })),
    });

    expect(reordered.digest).toBe(first.digest);
    expect(reordered.projection).toEqual(first.projection);
    expect(changedMetadata.reconciliation).toEqual(first.reconciliation);
    expect(changedMetadata.digest).not.toBe(first.digest);
    expect(changedValue.digest).not.toBe(first.digest);
    expect(changedProvenance.digest).not.toBe(first.digest);
  });

  it("resolves details for an older source of the same account", () => {
    const publication = publish([
      holding({ metadata: { sourceSheet: "First source" } }),
      holding({
        metadata: { sourceSheet: "Second source" },
        sourceDate: "2025-02-01",
      }),
    ]);
    expect(publication.projection.positions).toHaveLength(1);
    const suppressed = publication.projection.detailPositions?.[0];
    if (!suppressed) throw new Error("Expected a detail-only position");
    const detail = valuePortfolioPublication(publication.projection, quote, {
      view: "holdingDetail",
      positionKey: suppressed.positionKey,
    });
    expect(detail?.holding).toMatchObject({
      accountName: "Fake Stocks",
      sourceSheet: "First source",
      isCurrent: false,
    });
    expect(detail?.history).toHaveLength(1);
  });
  it("canonicalizes source decimals before converting to display numbers", () => {
    expect(canonicalDecimal("+001.2300e2")).toBe("123");
    expect(decimalToDisplayNumber("-0.0100")).toBe(-0.01);
    expect(() => decimalToDisplayNumber("1e-300")).toThrow(
      "supported source range",
    );
  });

  it("publishes exact native totals and keeps raw source precision", () => {
    const first = holding();
    const second = holding({ symbol: "BETA", instrumentName: "BETA" });

    const publication = publish([
      { ...first, currentValue: "9007199254740993.12345" },
      { ...second, currentValue: "0.00015" },
    ]);
    expect(publication.reconciliation.nativeTotals[0]?.currentValue).toBe(
      "9007199254740993.1237",
    );
    expect(publication.facts[0]?.row).toMatchObject({
      currentValue: "9007199254740993.12345",
    });
  });

  it("replays unchanged immutable facts with the same digest and no new writes", () => {
    const rows = [holding(), transaction()];
    const first = publish(rows);
    const replay = publish(rows, first.facts);
    const rebuilt = buildPortfolioPublication({
      existingFacts: [...first.facts].reverse(),
    });

    expect(replay.factsToPersist).toEqual([]);
    expect(replay.digest).toBe(first.digest);
    expect(rebuilt.digest).toBe(first.digest);
    expect(() =>
      publish([holding({ currentValue: 999 }), transaction()], first.facts),
    ).toThrow("Conflicting content");
  });

  it("retries and rebuilds cloned persistence output without digest drift", () => {
    const rows = [holding(), transaction()];
    const first = publish(rows);
    const persisted = structuredClone(first.factsToPersist);
    const replay = publish(rows, persisted);
    const rebuilt = buildPortfolioPublication({ existingFacts: persisted });

    expect(replay.factsToPersist).toEqual([]);
    expect(replay.digest).toBe(first.digest);
    expect(rebuilt.digest).toBe(first.digest);
    expect(rebuilt.identifiedFacts).toEqual(first.identifiedFacts);
    expect(() =>
      publish([holding({ currentValue: 999 }), transaction()], persisted),
    ).toThrow("Conflicting content");
  });

  it("preserves account identities when symbol-or-name text collides", () => {
    const first = publish([
      holding({ accountName: " b|c ", provider: "A", symbol: " xyz " }),
      holding({
        accountName: "c",
        provider: "a|b",
        instrumentName: "XYZ",
        symbol: undefined,
      }),
    ]);
    expect(first.projection.positions).toHaveLength(2);
    expect(
      new Set(
        first.identifiedFacts.map((fact) =>
          fact.identity.kind === "valuation"
            ? undefined
            : fact.identity.accountKey,
        ),
      ).size,
    ).toBe(2);

    const next = publish(
      [
        holding({
          accountName: "B|C",
          provider: "a",
          symbol: "XYZ",
          sourceDate: "2025-02-01",
        }),
      ],
      first.facts,
      2,
    );
    expect(
      next.projection.positions.filter(
        (position) => position.status === "current",
      ),
    ).toHaveLength(2);
  });

  it("keeps account totals, history and complete omissions independent for the same symbol", () => {
    const first = publish([
      holding({ accountName: "Broker A", currentValue: 125.1234 }),
      holding({
        accountName: "Broker B",
        investedAmount: 200,
        currentValue: 210.5678,
      }),
    ]);
    expect(first.reconciliation.currentCount).toBe(2);
    expect(first.projection.totals[0]?.currentValue).toBe("335.6912");
    expect(first.projection.assetClasses[0]?.totals).toEqual(
      first.projection.totals,
    );

    const next = publish(
      [
        holding({
          accountName: "Broker A",
          symbol: "BETA",
          instrumentName: "BETA",
          sourceDate: "2025-02-01",
        }),
        holding({
          accountName: "Broker B",
          sourceDate: "2025-02-01",
          investedAmount: 200,
          currentValue: 220,
        }),
      ],
      first.facts,
      2,
    );
    const alpha = next.projection.positions.filter(
      (position) => position.holding.row.symbol === "ALPHA",
    );

    expect(
      alpha.map((position) => [
        position.status,
        position.holding.row.accountName,
      ]),
    ).toEqual([
      ["current", "Broker B"],
      ["exited", "Broker A"],
    ]);
    expect(alpha.map((position) => position.history.length)).toEqual([2, 1]);
    expect(next.projection.totals[0]?.currentValue).toBe("340");
    expect(next.facts).toHaveLength(4);
  });

  it.each([
    {
      accountName: "Indian Stocks",
      assetClass: "indian_stock" as const,
      sheet: "Stock Investments",
      sourceType: "tickertape_stock_csv" as const,
    },
    {
      accountName: "Mutual Funds",
      assetClass: "mutual_fund" as const,
      sheet: "Mutual Funds",
      sourceType: "tickertape_mutual_fund_csv" as const,
    },
  ])(
    "deduplicates only the known workbook/Tickertape relationship for $accountName",
    ({ accountName, assetClass, sheet, sourceType }) => {
      const row = {
        accountName,
        assetClass,
        sourceType,
        currency: "INR" as const,
      };
      const publication = publish([
        holding({
          ...row,
          sourceType: "investment_portfolio_xlsx",
          provider: "Manual Workbook",
          metadata: { sourceSheet: sheet },
        }),
        holding({
          ...row,
          provider: "Tickertape",
          sourceDate: "2025-02-01",
          currentValue: 130,
        }),
        holding({ ...row, provider: "Other Broker", currentValue: 140 }),
        holding({
          ...row,
          accountName: "Separate Account",
          provider: "Tickertape",
          currentValue: 150,
        }),
        holding({
          ...row,
          sourceType: "investment_portfolio_xlsx",
          provider: "Manual Workbook",
          metadata: { sourceSheet: "Separate sheet" },
          currentValue: 160,
        }),
        holding({
          ...row,
          accountName: assetClass,
          provider: "workbook-tickertape",
          currentValue: 170,
        }),
      ]);

      expect(publication.reconciliation.currentCount).toBe(5);
      expect(publication.projection.totals[0]?.currentValue).toBe("750");
      expect(publication.facts).toHaveLength(6);
    },
  );

  it.each([
    { currentValue: "1000000000000000000000000" },
    { quantity: "1000000000000000000" },
    { currentValue: "999999999999999999999999.99995" },
    { pnlPercent: 1000000 },
  ])(
    "rejects values beyond effective Postgres numeric capacity: %j",
    (overrides) => {
      const row = holding();

      expect(() => publish([{ ...row, ...overrides }])).toThrow("capacity");
    },
  );

  it("preserves current and exited entries across overlapping source groups", () => {
    const first = publish([holding({ metadata: { sourceSheet: "Group A" } })]);
    const second = publish(
      [
        holding({
          sourceDate: "2025-02-01",
          metadata: { sourceSheet: "Group B" },
        }),
      ],
      first.facts,
      2,
    );
    const third = publish(
      [
        holding({
          symbol: "BETA",
          instrumentName: "BETA",
          sourceDate: "2025-03-01",
          metadata: { sourceSheet: "Group B" },
        }),
      ],
      second.facts,
      3,
    );
    const alpha = third.projection.positions.filter(
      (position) => position.holding.row.symbol === "ALPHA",
    );

    expect(alpha.map((position) => position.status)).toEqual([
      "current",
      "exited",
    ]);
    expect(new Set(alpha.map((position) => position.positionKey)).size).toBe(2);
    expect(
      alpha.map((position) =>
        position.history.map((fact) => fact.row.source.group),
      ),
    ).toEqual([["Group A"], ["Group B"]]);
  });

  it("exits workbook and Vested omissions together without combining their histories", () => {
    const workbook = publish([
      holding({
        sourceType: "investment_portfolio_xlsx",
        accountName: "US Stocks",
        provider: "Manual Workbook",
        assetClass: "us_stock",
        currency: "USD",
        metadata: { sourceSheet: "US stocks" },
      }),
    ]);
    const vested = publish(
      [
        holding({
          sourceType: "vested_drivewealth_xlsx",
          accountName: "US Stocks",
          provider: "Vested / DriveWealth",
          assetClass: "us_stock",
          currency: "USD",
          sourceDate: "2025-02-01",
        }),
      ],
      workbook.facts,
      2,
    );
    const omitted = publish(
      [
        holding({
          sourceType: "vested_drivewealth_xlsx",
          accountName: "US Stocks",
          provider: "Vested / DriveWealth",
          assetClass: "us_stock",
          currency: "USD",
          symbol: "BETA",
          instrumentName: "BETA",
          sourceDate: "2025-03-01",
        }),
      ],
      vested.facts,
      3,
    );

    expect(
      omitted.projection.positions.map((position) => [
        position.status,
        position.holding.row.symbol,
      ]),
    ).toEqual([
      ["current", "BETA"],
      ["exited", "ALPHA"],
    ]);
    expect(omitted.projection.positions[1]?.history).toHaveLength(1);
    expect(omitted.projection.detailPositions?.[0]?.history).toHaveLength(1);
    expect(omitted.reconciliation.holdingCount).toBe(3);
  });

  it("does not treat a partial Vested import as a complete workbook replacement", () => {
    const workbook = publish([
      holding({
        sourceType: "investment_portfolio_xlsx",
        accountName: "US Stocks",
        provider: "Manual Workbook",
        assetClass: "us_stock",
        currency: "USD",
        metadata: { sourceSheet: "US stocks" },
      }),
    ]);
    const row = holding({
      sourceType: "vested_drivewealth_xlsx",
      accountName: "US Stocks",
      provider: "Vested / DriveWealth",
      assetClass: "us_stock",
      currency: "USD",
      symbol: "BETA",
      instrumentName: "BETA",
      sourceDate: "2025-02-01",
    });
    const partial = publish(
      [{ ...row, source: { ...row.source, completeness: "partial" } }],
      workbook.facts,
      2,
    );

    expect(partial.reconciliation.currentCount).toBe(2);
    expect(partial.reconciliation.exitedCount).toBe(0);
  });

  it.each([false, true])(
    "keeps same-date NPS portal priority with reversed commit order %s",
    (portalFirst) => {
      const workbook = holding({
        sourceType: "investment_portfolio_xlsx",
        accountName: "NPS",
        provider: "NPS",
        instrumentName: "NPS",
        symbol: undefined,
        assetClass: "nps",
        currentValue: 110,
        metadata: { sourceSheet: "NPS" },
      });
      const portal = holding({
        sourceType: "nps_csv",
        accountName: "NPS",
        provider: "NPS",
        instrumentName: "NPS",
        symbol: undefined,
        assetClass: "nps",
        currentValue: 125,
        metadata: { sourceSheet: "NPS", npsDetails: { schemaVersion: 1 } },
      });
      const first = publish([portalFirst ? portal : workbook]);
      const result = publish([portalFirst ? workbook : portal], first.facts, 2);

      expect(result.projection.positions[0]?.holding.row.currentValue).toBe(
        "125",
      );
      expect(result.reconciliation.holdingCount).toBe(1);
      expect(result.reconciliation.factCount).toBe(2);
    },
  );

  it("exits omissions only in the same complete source group and restores re-entry", () => {
    const first = publish([
      holding(),
      holding({ instrumentName: "BETA", symbol: "BETA" }),
      holding({
        instrumentName: "EPF Summary",
        symbol: undefined,
        assetClass: "other",
        provider: "Workbook",
        metadata: { sourceSheet: "Investment Portfolio" },
      }),
    ]);
    const omitted = publish(
      [holding({ sourceDate: "2025-02-01" })],
      first.facts,
      2,
    );
    expect(
      omitted.projection.positions
        .filter((position) => position.status === "current")
        .map((position) => position.holding.row.instrumentName)
        .sort(),
    ).toEqual(["ALPHA", "EPF Summary"]);
    expect(
      omitted.projection.positions.find(
        (position) => position.status === "exited",
      )?.holding.row.symbol,
    ).toBe("BETA");

    const restored = publish(
      [
        holding({ sourceDate: "2025-03-01" }),
        holding({
          sourceDate: "2025-03-01",
          instrumentName: "BETA",
          symbol: "BETA",
        }),
      ],
      omitted.facts,
      3,
    );
    expect(restored.reconciliation.exitedCount).toBe(0);
  });

  it("does not apply omission-as-exit to explicitly partial snapshots", () => {
    const first = publish([
      holding(),
      holding({ instrumentName: "BETA", symbol: "BETA" }),
    ]);
    const row = holding({ sourceDate: "2025-02-01" });
    const next = publish(
      [{ ...row, source: { ...row.source, completeness: "partial" } }],
      first.facts,
      2,
    );

    expect(next.reconciliation.currentCount).toBe(2);
    expect(next.reconciliation.exitedCount).toBe(0);
  });

  it("keeps a partially sold holding current with its remaining quantity and sale history", () => {
    const first = publish([
      holding({ quantity: 10, investedAmount: 1000, currentValue: 1200 }),
      transaction({ quantity: 10, amount: 1000 }),
    ]);
    const next = publish(
      [
        holding({
          sourceDate: "2025-02-01",
          quantity: 6,
          investedAmount: 600,
          currentValue: 720,
        }),
        transaction({
          tradeDate: "2025-02-01",
          type: "sell",
          quantity: 4,
          amount: 480,
        }),
      ],
      first.facts,
      2,
    );
    const views = valuePortfolioPublication(next.projection);

    expect(views.positions.current).toHaveLength(1);
    expect(views.positions.current[0]?.quantity).toBe("6");
    expect(views.positions.exited).toEqual([]);
    expect(
      views.holdingDetails[0]?.history.map((point) => point.quantity),
    ).toEqual(["10", "6"]);
    expect(
      views.holdingDetails[0]?.transactions.map((flow) => [
        flow.type,
        flow.quantity,
      ]),
    ).toEqual([
      ["buy", "10"],
      ["sell", "4"],
    ]);
  });

  it("suppresses aggregates only for details in the same group and date", () => {
    const result = publish([
      holding(),
      holding({
        instrumentName: "Fake Summary",
        symbol: "TOTAL",
        currentValue: 999,
      }),
      holding({
        instrumentName: "Other Summary",
        symbol: "OTHER",
        accountName: "Other Account",
        currentValue: 50,
      }),
    ]);
    expect(result.reconciliation.currentCount).toBe(2);
    expect(result.reconciliation.nativeTotals[0]?.currentValue).toBe("170");
    expect(result.projection.timeline[0]?.totals[0]?.currentValue).toBe("170");
  });

  it("preserves identical same-day transaction occurrences while deduping repeated statements", () => {
    const first = publish([holding(), transaction(), transaction()]);
    const repeated = publish([transaction(), transaction()], first.facts, 2);

    expect(first.reconciliation.transactionCount).toBe(2);
    expect(repeated.reconciliation.transactionCount).toBe(2);
    expect(
      new Set(repeated.projection.cashFlows.map((fact) => fact.occurrenceKey))
        .size,
    ).toBe(2);
  });

  it("keeps transaction occurrence namespaces separate across source streams", () => {
    const result = publish([
      transaction(),
      transaction({ sourceType: "manual_snapshot" }),
    ]);
    expect(result.reconciliation.transactionCount).toBe(2);
  });

  it("applies a new quote without regrouping or changing the publication digest", () => {
    const publication = publish([
      holding(),
      holding({
        instrumentName: "US Fake",
        symbol: "USFAKE",
        currency: "USD",
        assetClass: "us_stock",
      }),
    ]);
    const frozen = JSON.stringify(publication);
    const first = valuePortfolioPublication(publication.projection, quote);
    const second = valuePortfolioPublication(publication.projection, {
      ...quote,
      rate: "90",
      status: "stale",
    });

    expect(first.overview.summary.currentValue).toBe(9720);
    expect(second.overview.summary.currentValue).toBe(10920);
    expect(second.overview.summary.exchangeRates[0]?.isStale).toBe(true);
    expect(JSON.stringify(publication)).toBe(frozen);
    expect(() => valuePortfolioPublication(publication.projection)).toThrow(
      "USD/INR exchange rate is unavailable",
    );
  });

  it("does not count unsupported currencies as rupees", () => {
    const publication = publish([
      holding(),
      holding({ currency: "BTC", symbol: "BTC", assetClass: "crypto" }),
    ]);
    expect(
      valuePortfolioPublication(publication.projection).overview.summary
        .currentValue,
    ).toBe(120);
    expect(
      publication.reconciliation.nativeTotals.map((total) => total.currency),
    ).toEqual(["BTC", "INR"]);
  });

  it("does not invent holding history before the first known snapshot", () => {
    const valuation = adaptLegacyRow({
      kind: "valuation",
      sourceType: "investment_portfolio_xlsx",
      valuationDate: "2024-01-01",
      investedAmount: 80,
      currentValue: 90,
      currency: "INR",
      metadata: {},
    });
    const result = valuePortfolioPublication(
      publish([holding(), valuation]).projection,
    );
    expect(result.overview.timeline).toEqual([
      {
        snapshotDate: "2025-01-01",
        investedAmount: 100,
        currentValue: 120,
        pnlAmount: 20,
        currency: "INR",
      },
    ]);
  });

  it("resolves cash-flow, source, and historical XIRR through existing analytics", () => {
    const exact = valuePortfolioPublication(
      publish([holding(), transaction()]).projection,
    );
    expect(exact.overview.performance.dataQuality).toBe("exact");
    expect(exact.holdingDetails[0]?.holding.xirrDataQuality).toBe("exact");

    const source = valuePortfolioPublication(
      publish([holding({ metadata: { xirr: 12 } })]).projection,
    );
    expect(source.overview.performance).toMatchObject({
      dataQuality: "source_provided",
      xirr: 12,
    });

    const previous = publish([holding({ sourceDate: "2023-01-01" })]);
    const historical = valuePortfolioPublication(
      publish([holding()], previous.facts, 2).projection,
    );
    expect(historical.holdingDetails[0]?.holding.xirrDataQuality).toBe(
      "estimated",
    );
  });

  it("rejects invalid source dates and conflicting provenance", () => {
    const invalid = holding();
    expect(() => publish([{ ...invalid, sourceDate: "2025-02-30" }])).toThrow(
      "Invalid financial date",
    );
    const input: PublicationInput = {
      existingFacts: [],
      batch: {
        id: "fake",
        parserVersion: "v1",
        sequence: -1,
        fallbackDate: "2025-01-01",
        rows: [invalid],
      },
    };
    expect(() => buildPortfolioPublication(input)).toThrow(
      "Invalid import provenance",
    );
  });

  it("builds a deterministic empty publication", () => {
    const result = buildPortfolioPublication({ existingFacts: [] });
    expect(result.reconciliation.factCount).toBe(0);
    expect(
      valuePortfolioPublication(result.projection).overview.summary,
    ).toMatchObject({ investedAmount: 0, currentValue: 0, asOfDate: null });
  });
});

it("reprocesses execution lots with corrected reported proceeds and keeps exact native sale amounts", () => {
  const sale = transaction({
    type: "sell",
    metadata: {
      realizedSale: {
        executionId: "fake-execution",
        lotId: "fake-lot",
        acquisitionDate: "2023-01-01",
        costBasis: "5.00001",
        realizedPnl: "5.12344",
      },
    },
  });
  const first = publish([holding(), { ...sale, amount: "10.12345" }]);
  const second = publish(
    [
      {
        ...sale,
        amount: "12.12345",
        metadata: {
          realizedSale: {
            ...sale.metadata.realizedSale,
            costBasis: "5.00001",
            realizedPnl: "7.12344",
          },
        },
      },
    ],
    first.facts,
    2,
  );
  const detail = valuePortfolioPublication(second.projection, undefined, {
    view: "holdingDetail",
    positionKey: second.projection.positions[0]?.positionKey ?? "",
  });

  expect(detail?.sales).toHaveLength(1);
  expect(detail?.sales[0]).toMatchObject({
    proceeds: "12.12345",
    costBasis: "5.00001",
    realizedPnl: "7.12344",
  });
  expect(second.projection.cashFlows).toEqual([]);
  expect(second.facts).toHaveLength(3);
});

it("retains SQL sale occurrences split across batches by overlapping upserts", () => {
  const lot = transaction({
    type: "sell",
    amount: 20,
    quantity: 1,
    metadata: {
      realizedSale: {
        acquisitionDate: "2023-01-01",
        costBasis: "10",
        realizedPnl: "10",
      },
    },
  });
  const first = publish([
    holding(),
    {
      ...lot,
      numericProvenance: { amount: "persisted_decimal" },
      metadata: {
        ...lot.metadata,
        realizedSaleIdentity: JSON.stringify([realizedSaleIdentity(lot), 2]),
      },
    },
  ]);
  const second = publish(
    [
      {
        ...lot,
        numericProvenance: { amount: "persisted_decimal" },
        metadata: {
          ...lot.metadata,
          realizedSaleIdentity: JSON.stringify([realizedSaleIdentity(lot), 1]),
        },
      },
    ],
    first.facts,
    2,
  );
  const third = publish([lot, lot], second.facts, 3);

  expect(second.projection.positions[0]?.transactions).toHaveLength(2);
  expect(third.projection.positions[0]?.transactions).toHaveLength(2);
});

it("matches idless SQL sale identity after numeric rounding and exact source reprocessing", () => {
  const row = transaction({
    type: "sell",
    amount: 20.123456,
    quantity: 1.12345678901,
    metadata: {
      realizedSale: {
        acquisitionDate: "2023-01-01",
        costBasis: "10",
        realizedPnl: "10.123456",
      },
    },
  });
  const storedIdentity = JSON.stringify([realizedSaleIdentity(row), 1]);
  const first = publish([
    holding(),
    {
      ...row,
      amount: "20.1235",
      quantity: "1.123456789",
      numericProvenance: {
        amount: "persisted_decimal",
        quantity: "persisted_decimal",
      },
      metadata: { ...row.metadata, realizedSaleIdentity: storedIdentity },
    },
  ]);
  const second = publish([row], first.facts, 2);

  expect(second.projection.positions[0]?.transactions).toHaveLength(1);
  expect(second.projection.positions[0]?.transactions[0]?.row.amount).toBe(
    "20.123456",
  );
});

it("archives a selected overlap source while retaining independent same-symbol accounts and exact history", () => {
  const original = publish([
    holding({
      sourceType: "investment_portfolio_xlsx",
      provider: "Manual Workbook",
      accountName: "Indian Stocks",
      metadata: { sourceSheet: "Stock Investments" },
      currentValue: 0.1,
      investedAmount: 0.1,
    }),
    holding({
      provider: "Tickertape",
      accountName: "Indian Stocks",
      sourceDate: "2025-02-01",
      currentValue: 0.2,
      investedAmount: 0.2,
    }),
    holding({
      accountName: "Independent",
      symbol: "BETA",
      instrumentName: "BETA",
      currentValue: 0.3,
      investedAmount: 0.3,
    }),
    holding({
      provider: "Other Broker",
      accountName: "Separate Account",
      currentValue: 0.4,
      investedAmount: 0.4,
    }),
  ]);
  const selected = original.projection.positions.find(
    (position) =>
      position.status === "current" &&
      position.holding.row.provider === "Tickertape",
  );
  if (!selected) throw new Error("Missing selected source");
  const archived = visibleAccountProjection(
    original.projection,
    new Set([selected.holding.accountKey]),
  );

  expect(
    archived.positions
      .filter((position) => position.status === "current")
      .map((position) => position.holding.row.accountName)
      .sort(),
  ).toEqual(["Independent", "Separate Account"]);
  expect(archived.totals[0]?.currentValue).toBe("0.7");
  expect(
    buildPortfolioPublication({ existingFacts: original.facts }).projection,
  ).toEqual(original.projection);
});

it("uses the latest visible date after archival regardless of indexed position ordering", () => {
  const original = publish([
    holding({ accountName: "A", symbol: "A", sourceDate: "2025-03-01" }),
    holding({ accountName: "B", symbol: "B", sourceDate: "2025-04-01" }),
    holding({ accountName: "C", symbol: "C", sourceDate: "2025-06-01" }),
  ]);
  const archivedAccount = original.projection.positions.find(
    (position) => position.holding.row.symbol === "C",
  )?.holding.accountKey;
  if (!archivedAccount) throw new Error("Missing account");
  const reordered = {
    ...original.projection,
    positions: [...original.projection.positions].reverse(),
  };
  const visible = visibleAccountProjection(
    reordered,
    new Set([archivedAccount]),
  );
  const { summary, timeline } = valuePortfolioPublication(visible, undefined, {
    view: "overview",
  });

  expect(summary.asOfDate).toBe("2025-04-01");
  expect(
    timeline.map((point) => [point.snapshotDate, point.currentValue]),
  ).toEqual([
    ["2025-03-01", 120],
    ["2025-04-01", 240],
  ]);
});

it("does not invent observations when every account is archived", () => {
  const { projection } = publish([holding()]);
  const hidden = new Set(
    projection.positions.map((position) => position.holding.accountKey),
  );
  const visible = visibleAccountProjection(projection, hidden);

  expect(visible.asOfDate).toBeNull();
  expect(visible.timeline).toEqual([]);
  expect(visible.assetClasses[0]?.timeline).toEqual([]);
});
