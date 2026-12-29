import { financialFields } from "./exact-adapter";
import {
  exactNormalizedImportRowSchema,
  type ExactNormalizedImportRow,
  type ExactParseResult,
} from "./exact-types";
import {
  FinancialDecimal,
  decimalFromLegacyNumber,
  canonicalizeDecimal,
  parseSourceDecimal,
} from "./numeric";
import { getSourceDecimals } from "./source-decimals";
import { legacySourceMetadata } from "./source";
import { normalizedImportRowSchema, type ParseResult } from "./types";

export function preserveParsedDecimals(result: ParseResult): ExactParseResult {
  const rows = result.rows.map((row) => {
    const numericProvenance: ExactNormalizedImportRow["numericProvenance"] = {};
    const values: Record<string, unknown> = {
      ...normalizedImportRowSchema.parse(row),
      source: legacySourceMetadata(row),
      numericProvenance,
    };
    const raw = getSourceDecimals(row);
    if (!raw)
      throw new Error("Parser did not retain its source financial cells");

    for (const field of financialFields) {
      if (field === "investedAmount" && row.sourceType === "nps_csv") continue;

      const decimal = parseSourceDecimal(raw[field]);
      const value = values[field];

      if (decimal !== undefined) {
        values[field] = decimal;
        numericProvenance[field] = "source_decimal";
      } else if (typeof value === "number") {
        values[field] = decimalFromLegacyNumber(value);
        numericProvenance[field] =
          typeof raw[field] === "number"
            ? "xlsx_float64"
            : value === 0
              ? "default"
              : "legacy_float64";
      }
    }

    if (row.sourceType === "nps_csv") {
      const contribution = parseSourceDecimal(raw.totalContribution);
      const withdrawal = parseSourceDecimal(raw.totalWithdrawal) ?? "0";
      if (contribution === undefined) {
        throw new Error(
          "NPS summary is missing exact contribution or withdrawal values",
        );
      }

      values.investedAmount = canonicalizeDecimal(
        new FinancialDecimal(contribution).minus(withdrawal).toFixed(),
      );
      numericProvenance.investedAmount = "derived_decimal";
    }

    return exactNormalizedImportRowSchema.parse(values);
  });

  return {
    ...result,
    parserVersion: `${result.parserVersion}-decimal-v1`,
    rows,
  };
}
