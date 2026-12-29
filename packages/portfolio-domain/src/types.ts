import type {
  AssetClass,
  Currency,
  ExactNormalizedImportRow,
} from "@investment-sync/importers";

export type HoldingRow = Extract<ExactNormalizedImportRow, { kind: "holding" }>;
export type TransactionRow = Extract<
  ExactNormalizedImportRow,
  { kind: "transaction" }
>;
export type ValuationRow = Extract<
  ExactNormalizedImportRow,
  { kind: "valuation" }
>;

export type SourceSnapshotRow = Extract<
  ExactNormalizedImportRow,
  { kind: "source_snapshot" }
>;

export interface SourceSnapshotFact {
  row: SourceSnapshotRow;
  provenance: ImportProvenance;
  accountKey: string;
  sourceGroupKey: string;
  snapshotDate: string;
  factKey: string;
}

export interface ImportProvenance {
  batchId: string;
  parserVersion: string;
  sequence: number;
  // SQL corrections keep row creation order in sequence; observation order can advance.
  sourceSequence?: number;
  rowNumber: number;
  fallbackDate: string;
  legacyId?: string;
}

export interface PortfolioFact {
  row: ExactNormalizedImportRow;
  provenance: ImportProvenance;
}

export type FactIdentity =
  | {
      kind: "holding";
      accountKey: string;
      instrumentKey: string;
      positionKey: string;
      sourceGroupKey: string;
      canonicalPositionKey: string;
      snapshotKey: string;
      snapshotDate: string;
    }
  | {
      kind: "transaction";
      accountKey: string;
      instrumentKey: string;
      positionKey: string;
      occurrenceKey: string;
    }
  | { kind: "valuation"; valuationKey: string }
  | {
      kind: "source_snapshot";
      accountKey: string;
      sourceGroupKey: string;
      snapshotKey: string;
      snapshotDate: string;
    };

export interface IdentifiedFact extends PortfolioFact {
  identity: FactIdentity;
}

export interface PublicationInput {
  existingFacts: PortfolioFact[];
  batch?: {
    id: string;
    parserVersion: string;
    sequence: number;
    fallbackDate: string;
    rows: ExactNormalizedImportRow[];
  };
}

export interface HoldingFact {
  row: HoldingRow;
  provenance: ImportProvenance;
  accountKey: string;
  instrumentKey: string;
  positionKey: string;
  canonicalPositionKey: string;
  sourceGroupKey: string;
  snapshotDate: string;
  factKey: string;
  snapshotCreationOrder?: Pick<ImportProvenance, "sequence" | "rowNumber">;
}

export interface TransactionFact {
  row: TransactionRow;
  provenance: ImportProvenance;
  accountKey: string;
  instrumentKey: string;
  positionKey: string;
  occurrenceKey: string;
}

export interface NativeTotal {
  currency: Currency;
  investedAmount: string;
  currentValue: string;
  pnlAmount: string;
}

export interface NativeTimelinePoint {
  snapshotDate: string;
  totals: NativeTotal[];
  displayAmounts?: Array<
    [currency: Currency, investedAmount: number, currentValue: number]
  >;
}

export interface PositionProjection {
  positionKey: string;
  status: "current" | "exited";
  holding: HoldingFact;
  history: HoldingFact[];
  transactions: TransactionFact[];
  // The legacy asset-class XIRR uses all accounts for the instrument.
  instrumentHistory: HoldingFact[];
  instrumentTransactions: TransactionFact[];
}

export interface PortfolioProjection {
  projectorVersion: "portfolio-v1";
  asOfDate: string | null;
  positions: PositionProjection[];
  detailPositions?: PositionProjection[];
  sourceSnapshots?: SourceSnapshotFact[];
  totals: NativeTotal[];
  assetClasses: Array<{
    assetClass: AssetClass;
    totals: NativeTotal[];
    timeline: NativeTimelinePoint[];
  }>;
  timeline: NativeTimelinePoint[];
  hasExplicitValuations: boolean;
  valuations: ValuationRow[];
  cashFlows: TransactionFact[];
}

export interface PortfolioPublication {
  facts: PortfolioFact[];
  factsToPersist: IdentifiedFact[];
  identifiedFacts: IdentifiedFact[];
  projection: PortfolioProjection;
  reconciliation: {
    factCount: number;
    holdingCount: number;
    transactionCount: number;
    valuationCount: number;
    sourceSnapshotCount?: number;
    currentCount: number;
    exitedCount: number;
    nativeTotals: NativeTotal[];
  };
  digest: string;
}

export interface HistoricalUsdInrRate {
  rate: string;
  rateDate: string;
}

export type ValuationQuote = (
  | { status: "unavailable" }
  | {
      status: "fresh" | "stale";
      rate: string;
      fetchedAt: string;
      provider: "frankfurter";
    }
) & {
  historicalRates?: Record<string, HistoricalUsdInrRate>;
  timelinePolicy?: "legacySpot";
};
