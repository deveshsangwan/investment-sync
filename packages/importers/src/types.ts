import { z } from "zod";
import { canonicalDecimalSchema } from "./numeric";
import { isValidCalendarDateParts } from "./calendar";

export type ImportSourceType = z.infer<typeof importSourceTypeSchema>;
export type AssetClass = z.infer<typeof assetClassSchema>;
export type Currency = z.infer<typeof currencySchema>;

export interface ImportFile {
  fileName: string;
  mimeType?: string;
  content: Buffer;
}

export interface DetectionResult {
  sourceType: ImportSourceType;
  confidence: number;
  reason: string;
}

export interface NormalizedHoldingRow extends z.infer<
  typeof normalizedHoldingRowSchema
> {
  kind: "holding";
}

export interface NormalizedTransactionRow extends z.infer<
  typeof normalizedTransactionRowSchema
> {
  kind: "transaction";
}

export interface NormalizedValuationRow extends z.infer<
  typeof normalizedValuationRowSchema
> {
  kind: "valuation";
}

export interface NormalizedSourceSnapshotRow extends z.infer<
  typeof normalizedSourceSnapshotRowSchema
> {
  kind: "source_snapshot";
}

export type NormalizedImportRow =
  | NormalizedHoldingRow
  | NormalizedTransactionRow
  | NormalizedValuationRow
  | NormalizedSourceSnapshotRow;

export interface ParseResult {
  sourceType: ImportSourceType;
  parserVersion: string;
  rows: NormalizedImportRow[];
  warnings: string[];
}

export interface PortfolioImporter {
  sourceType: ImportSourceType;
  parserVersion: string;
  detect(file: ImportFile): DetectionResult;
  parse(
    file: ImportFile,
    options?: { preserveDecimalMeaning?: boolean },
  ): ParseResult;
}

export const importSourceTypeSchema = z.enum([
  "investment_portfolio_xlsx",
  "nps_csv",
  "tickertape_stock_csv",
  "tickertape_mutual_fund_csv",
  "vested_drivewealth_xlsx",
  "manual_snapshot",
  "cas_pdf",
  "unknown",
]);

export const assetClassSchema = z.enum([
  "indian_stock",
  "mutual_fund",
  "us_stock",
  "nps",
  "ulip",
  "crypto",
  "cash",
  "other",
]);

export const currencySchema = z.enum(["INR", "USD", "BTC", "ETH", "OTHER"]);

const metadataSchema = z.record(z.unknown());
export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [yearText = "", monthText = "", dayText = ""] = value.split("-");
    return isValidCalendarDateParts(
      Number(yearText),
      Number(monthText),
      Number(dayText),
    );
  }, "Invalid calendar date");

export const realizedSaleSchema = z.object({
  acquisitionDate: isoDateSchema.optional(),
  costBasis: canonicalDecimalSchema,
  realizedPnl: canonicalDecimalSchema,
  executionId: z.string().min(1).optional(),
  lotId: z.string().min(1).optional(),
});
export type RealizedSale = z.infer<typeof realizedSaleSchema>;

export const normalizedHoldingRowSchema = z.object({
  kind: z.literal("holding"),
  sourceType: importSourceTypeSchema,
  sourceDate: isoDateSchema.optional(),
  accountName: z.string().min(1),
  provider: z.string().min(1),
  instrumentName: z.string().min(1),
  policyId: z.string().min(1).optional(),
  symbol: z.string().min(1).optional(),
  isin: z.string().min(1).optional(),
  assetClass: assetClassSchema,
  currency: currencySchema,
  quantity: z.number().finite().optional(),
  investedAmount: z.number().finite(),
  currentValue: z.number().finite(),
  pnlAmount: z.number().finite().optional(),
  pnlPercent: z.number().finite().optional(),
  metadata: metadataSchema,
});

export const normalizedTransactionRowSchema = z.object({
  kind: z.literal("transaction"),
  sourceType: importSourceTypeSchema,
  accountName: z.string().min(1),
  provider: z.string().min(1),
  instrumentName: z.string().min(1),
  policyId: z.string().min(1).optional(),
  symbol: z.string().min(1).optional(),
  assetClass: assetClassSchema,
  currency: currencySchema,
  tradeDate: isoDateSchema,
  type: z.enum([
    "buy",
    "sell",
    "dividend",
    "fee",
    "transfer",
    "contribution",
    "redemption",
  ]),
  quantity: z.number().finite().optional(),
  price: z.number().finite().optional(),
  amount: z.number().finite(),
  metadata: z
    .object({
      realizedSaleIdentity: z.string().optional(),
      realizedSale: realizedSaleSchema.optional(),
    })
    .catchall(z.unknown()),
});

export const normalizedValuationRowSchema = z.object({
  kind: z.literal("valuation"),
  sourceType: importSourceTypeSchema,
  valuationDate: isoDateSchema,
  investedAmount: z.number().finite(),
  currentValue: z.number().finite(),
  pnlAmount: z.number().finite().optional(),
  currency: currencySchema,
  metadata: metadataSchema,
});

export const normalizedSourceSnapshotRowSchema = z.object({
  kind: z.literal("source_snapshot"),
  sourceType: importSourceTypeSchema,
  sourceDate: isoDateSchema.optional(),
  accountName: z.string().trim().min(1),
  provider: z.string().trim().min(1),
  assetClass: assetClassSchema,
  currency: currencySchema,
  sourceGroup: z.string(),
  completeness: z.literal("complete"),
  metadata: metadataSchema,
});

export const normalizedImportRowSchema = z.discriminatedUnion("kind", [
  normalizedHoldingRowSchema,
  normalizedTransactionRowSchema,
  normalizedValuationRowSchema,
  normalizedSourceSnapshotRowSchema,
]) satisfies z.ZodType<NormalizedImportRow>;
