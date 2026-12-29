import { readFileSync } from "node:fs";
import {
  accountKey,
  instrumentKey,
} from "../../packages/portfolio-domain/src/identity";
import {
  parseImportFile,
  legacySourceMetadata,
  type ParseResult,
} from "../../packages/importers/src/index";

if (require.main === module) {
  const input = JSON.parse(readFileSync(0, "utf8")) as {
    originalFileName: string;
    contentBase64: string;
  };
  const parsed = parseImportFile({
    fileName: input.originalFileName,
    content: Buffer.from(input.contentBase64, "base64"),
  });
  process.stdout.write(JSON.stringify(profileParsedSource(parsed)));
}

export function profileParsedSource(parsed: ParseResult) {
  const accountKeys = new Set<string>();
  const instrumentKeys = new Set<string>();
  const positionKeys = new Set<string>();
  const assetClasses = new Set<string>();
  const timelineDates = new Set<string>();
  const rowKindCounts = new Map<string, number>();
  const currencyCounts = new Map<string, number>();

  for (const row of parsed.rows) {
    rowKindCounts.set(row.kind, (rowKindCounts.get(row.kind) ?? 0) + 1);
    currencyCounts.set(
      row.currency,
      (currencyCounts.get(row.currency) ?? 0) + 1,
    );
    if (row.kind !== "valuation") {
      accountKeys.add(accountKey(row));
    }
    if (row.kind === "holding" || row.kind === "transaction") {
      instrumentKeys.add(instrumentKey(row));
    }
    if (row.kind === "holding") {
      positionKeys.add(
        JSON.stringify([
          accountKey(row),
          instrumentKey(row),
          legacySourceMetadata(row).group,
        ]),
      );
      assetClasses.add(row.assetClass);
    }
    const date =
      row.kind === "holding" || row.kind === "source_snapshot"
        ? row.sourceDate
        : row.kind === "transaction"
          ? row.tradeDate
          : row.valuationDate;
    if (date) timelineDates.add(date);
  }

  return {
    sourceType: parsed.sourceType,
    parserVersion: parsed.parserVersion,
    normalizedRows: parsed.rows.length,
    normalizedSerializedBytes: Buffer.byteLength(JSON.stringify(parsed.rows)),
    distinctAccounts: accountKeys.size,
    distinctInstruments: instrumentKeys.size,
    projectedFactWrites: parsed.rows.length,
    projectedReadModelWrites:
      positionKeys.size + assetClasses.size + timelineDates.size + 2,
    rowKindCounts: [...rowKindCounts].map(([key, count]) => ({ key, count })),
    currencyCounts: [...currencyCounts].map(([key, count]) => ({ key, count })),
  };
}
