import { parseVestedSales } from "./vested-sales";
import { parseSourceDecimal } from "./numeric";
import { parseVestedUnrealizedSheet } from "./vested-unrealized";
import { getSourceDecimals, withSourceDecimals } from "./source-decimals";
import * as XLSX from "xlsx";
import type {
  AssetClass,
  Currency,
  ImportFile,
  NormalizedHoldingRow,
  NormalizedSourceSnapshotRow,
  NormalizedImportRow,
  ParseResult,
  PortfolioImporter,
} from "./types";
import {
  findHeaderRow,
  INVESTMENT_PORTFOLIO_SUMMARY_SHEET,
  NPS_SOURCE_SHEET,
  objectFromRow,
  parseNumber,
  parseRequiredNumber,
  pick,
  requireColumns,
  requireHeaderRow,
  toStringValue,
  toIsoDate,
  type RequiredColumns,
} from "./utils";

function readWorkbook(file: ImportFile, preserveFormulaStubs = false) {
  return XLSX.read(file.content, {
    type: "buffer",
    cellDates: true,
    sheetStubs: preserveFormulaStubs,
  });
}

function workbookRows(workbook: XLSX.WorkBook, sheetName: string) {
  const sheet = workbook.Sheets[sheetName];

  if (!sheet) return [];

  return XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: "",
  });
}

export const vestedDrivewealthImporter: PortfolioImporter = {
  sourceType: "vested_drivewealth_xlsx",
  parserVersion: "vested-drivewealth-v5",
  detect(file: ImportFile) {
    if (!file.fileName.toLowerCase().endsWith(".xlsx")) {
      return {
        sourceType: "vested_drivewealth_xlsx",
        confidence: 0,
        reason: "Not an XLSX file",
      };
    }
    const workbook = XLSX.read(file.content, {
      type: "buffer",
      bookSheets: true,
    });
    const hasVestedSheets = workbook.SheetNames.some((name) =>
      ["Unrealized P&L - Summary", "Realized P&L - Summary"].includes(
        name.trim(),
      ),
    );
    return {
      sourceType: "vested_drivewealth_xlsx",
      confidence: hasVestedSheets ? 0.95 : 0,
      reason: hasVestedSheets
        ? "Vested/DriveWealth P&L sheets detected"
        : "Vested sheets not found",
    };
  },
  parse(file: ImportFile): ParseResult {
    const workbook = readWorkbook(file, true);
    const vestedSheet = (name: string) => {
      const matches = workbook.SheetNames.filter(
        (sheet) => sheet.trim() === name,
      );
      if (matches.length > 1)
        throw new Error(`Vested report has ambiguous ${name} sheets`);

      return matches[0] ?? name;
    };
    const vestedRows = (name: string) =>
      workbookRows(workbook, vestedSheet(name));
    const holdings = parseVestedUnrealizedSheet(
      workbook.Sheets[vestedSheet("Unrealized P&L - Summary")],
    );

    const sales = parseVestedSales(
      vestedRows("Realized P&L - Breakdown"),
      vestedRows("Realized P&L - Summary"),
    );

    return {
      sourceType: "vested_drivewealth_xlsx",
      parserVersion: this.parserVersion,
      rows: [
        ...holdings,
        ...sales.transactions,
        withSourceDecimals<NormalizedSourceSnapshotRow>(
          {
            kind: "source_snapshot",
            sourceType: "vested_drivewealth_xlsx",
            accountName: "US Stocks",
            provider: "Vested / DriveWealth",
            assetClass: "us_stock",
            currency: "USD",
            sourceGroup: "",
            completeness: "complete",
            metadata: { evidenceSheet: "Unrealized P&L - Summary" },
          },
          {},
        ),
      ],
      warnings: [...sales.warnings],
    };
  },
};

export const investmentPortfolioWorkbookImporter: PortfolioImporter = {
  sourceType: "investment_portfolio_xlsx",
  parserVersion: "investment-portfolio-workbook-v5",
  detect(file: ImportFile) {
    if (!file.fileName.toLowerCase().endsWith(".xlsx")) {
      return {
        sourceType: "investment_portfolio_xlsx",
        confidence: 0,
        reason: "Not an XLSX file",
      };
    }
    const workbook = XLSX.read(file.content, {
      type: "buffer",
      bookSheets: true,
    });
    const expectedSheets = [
      INVESTMENT_PORTFOLIO_SUMMARY_SHEET,
      "Stock Investments",
      "Mutual Funds",
      "NPS",
      "ULIPS",
      "Crypto",
    ];
    const matches = expectedSheets.filter((sheet) =>
      workbook.SheetNames.includes(sheet),
    ).length;
    return {
      sourceType: "investment_portfolio_xlsx",
      confidence: matches >= 3 ? 0.85 : 0,
      reason:
        matches >= 3
          ? "Current personal investment workbook sheets detected"
          : "Workbook layout not recognized",
    };
  },
  parse(file: ImportFile, options): ParseResult {
    const workbook = readWorkbook(file);
    const rows = workbookRows(workbook, INVESTMENT_PORTFOLIO_SUMMARY_SHEET);
    const headerRow = findHeaderRow(rows, [
      "Date",
      "Asset Type",
      "Investment Amount",
      "Current Value",
    ]);
    if (headerRow < 0)
      throw new Error("Could not find Investment Portfolio summary header row");

    const headers = rows[headerRow] ?? [];
    const initialDate = firstPortfolioDate(rows.slice(headerRow + 1), headers);
    const valuationRows: NormalizedImportRow[] = rows
      .slice(headerRow + 1)
      .flatMap((row): NormalizedImportRow[] => {
        const record = objectFromRow(headers, row);
        const assetType = toStringValue(record["asset type"]).trim();
        if (assetType.toLowerCase() === "total") {
          const valuationDate = toIsoDate(record.date);
          if (!valuationDate) return [];
          return [
            withSourceDecimals(
              {
                kind: "valuation" as const,
                sourceType: "investment_portfolio_xlsx" as const,
                valuationDate,
                investedAmount: parseRequiredNumber(
                  record["investment amount"],
                ),
                currentValue: parseRequiredNumber(record["current value"]),
                pnlAmount: parseNumber(record["gain/loss"]),
                currency: "INR" as const,
                metadata: { sourceSheet: INVESTMENT_PORTFOLIO_SUMMARY_SHEET },
              },
              {
                investedAmount: record["investment amount"],
                currentValue: record["current value"],
                pnlAmount: record["gain/loss"],
              },
            ),
          ];
        }
        return [];
      });
    const detailedRows = dedupeHoldingRows(
      [
        ...parseStockInvestments(workbook, initialDate),
        ...parseMutualFunds(workbook, initialDate),
        ...parseNps(workbook, initialDate),
        ...parseUlips(workbook, initialDate),
        ...parseCrypto(workbook, initialDate),
        ...parseUsStocks(workbook, initialDate),
      ],
      options?.preserveDecimalMeaning ?? false,
    );
    const parsedRows = [...valuationRows, ...detailedRows.rows];
    const warnings = [
      ...detailedRows.warnings,
      ...(parsedRows.length === 0
        ? ["No holdings or valuations were parsed from the workbook"]
        : []),
    ];

    return {
      sourceType: "investment_portfolio_xlsx",
      parserVersion: this.parserVersion,
      rows: parsedRows,
      warnings,
    };
  },
};

const STOCK_INVESTMENTS_COLUMNS = {
  Security: ["security"],
  "Invested Value": ["invested value rs", "invested value"],
  "Current Value": ["current value rs", "current value"],
} satisfies RequiredColumns;

function parseStockInvestments(
  workbook: XLSX.WorkBook,
  initialDate?: string,
): NormalizedHoldingRow[] {
  const rows = workbookRows(workbook, "Stock Investments");
  if (rows.length === 0) return [];
  // A single anchor lets requireColumns report renamed money columns
  // instead of silently skipping every holding on the sheet.
  const headerRow = requireHeaderRow(rows, ["Security"], "Stock Investments");

  const headers = rows[headerRow] ?? [];
  requireColumns(headers, STOCK_INVESTMENTS_COLUMNS, "Stock Investments");

  let sourceDate = initialDate;
  return rows.slice(headerRow + 1).flatMap((row) => {
    const record = objectFromRow(headers, row);
    const symbol = toStringValue(
      pick(record, STOCK_INVESTMENTS_COLUMNS.Security),
    ).trim();

    const date = sectionDate(row);
    if (date) {
      sourceDate = date;
      return [];
    }

    if (!symbol || ["stocks/etfs", "total"].includes(symbol.toLowerCase())) {
      return [];
    }

    const investedAmount = parseNumber(
      pick(record, STOCK_INVESTMENTS_COLUMNS["Invested Value"]),
    );
    const currentValue = parseNumber(
      pick(record, STOCK_INVESTMENTS_COLUMNS["Current Value"]),
    );
    if (investedAmount === undefined && currentValue === undefined) return [];
    if (investedAmount === undefined || currentValue === undefined) {
      throw new Error(
        `Stock Investments sheet row for "${symbol}" is missing a required value (Invested Value or Current Value)`,
      );
    }

    // A zero pair marks a template or aggregate row across all named sheets.
    if (investedAmount === 0 && currentValue === 0) return [];

    return [
      withSourceDecimals(
        {
          kind: "holding",
          sourceType: "investment_portfolio_xlsx",
          sourceDate,
          accountName: "Indian Stocks",
          provider: "Manual Workbook",
          instrumentName: symbol,
          symbol,
          assetClass: "indian_stock",
          currency: "INR",
          quantity: parseNumber(pick(record, ["quantity"])),
          investedAmount,
          currentValue,
          pnlAmount: parseNumber(pick(record, ["p & l rs", "p & l"])),
          pnlPercent: parseNumber(pick(record, ["net change %"])),
          metadata: {
            sourceSheet: "Stock Investments",
            smallcases: parseNumber(pick(record, ["no. of smallcases"])),
            averageCost: parseNumber(
              pick(record, ["average cost rs", "average cost"]),
            ),
            portfolioWeight: parseNumber(pick(record, ["portfolio weight %"])),
            ltp: parseNumber(pick(record, ["ltp rs", "ltp"])),
            dailyChangeAmount: parseNumber(
              pick(record, ["daily change rs", "daily change"]),
            ),
            dailyChangePercent: parseNumber(pick(record, ["daily change %"])),
          },
        },
        {
          quantity: pick(record, ["quantity"]),
          investedAmount: pick(
            record,
            STOCK_INVESTMENTS_COLUMNS["Invested Value"],
          ),
          currentValue: pick(
            record,
            STOCK_INVESTMENTS_COLUMNS["Current Value"],
          ),
          pnlAmount: pick(record, ["p & l rs", "p & l"]),
        },
      ),
    ];
  });
}

const MUTUAL_FUNDS_COLUMNS = {
  "Fund Name": ["fund name"],
  "Invested Amount": [
    "invested amt rs",
    "invested amt",
    "invested amount",
    "invested value",
  ],
  "Current Value": ["current value rs", "current value"],
} satisfies RequiredColumns;

function parseMutualFunds(
  workbook: XLSX.WorkBook,
  initialDate?: string,
): NormalizedHoldingRow[] {
  const rows = workbookRows(workbook, "Mutual Funds");
  if (rows.length === 0) return [];
  const headerRow = requireHeaderRow(rows, ["Fund Name"], "Mutual Funds");

  const headers = rows[headerRow] ?? [];
  requireColumns(headers, MUTUAL_FUNDS_COLUMNS, "Mutual Funds");

  let sourceDate = initialDate;
  return rows.slice(headerRow + 1).flatMap((row) => {
    const record = objectFromRow(headers, row);
    const fundName = toStringValue(
      pick(record, MUTUAL_FUNDS_COLUMNS["Fund Name"]),
    ).trim();

    const date = sectionDate(row);
    if (date) {
      sourceDate = date;
      return [];
    }

    if (!fundName || fundName.toLowerCase() === "total") return [];

    const investedAmount = parseNumber(
      pick(record, MUTUAL_FUNDS_COLUMNS["Invested Amount"]),
    );
    const currentValue = parseNumber(
      pick(record, MUTUAL_FUNDS_COLUMNS["Current Value"]),
    );
    if (investedAmount === undefined && currentValue === undefined) return [];
    if (investedAmount === undefined || currentValue === undefined) {
      throw new Error(
        `Mutual Funds sheet row for "${fundName}" is missing a required value (Invested Amount or Current Value)`,
      );
    }

    if (investedAmount === 0 && currentValue === 0) return [];

    return [
      withSourceDecimals(
        {
          kind: "holding",
          sourceType: "investment_portfolio_xlsx",
          sourceDate,
          accountName: "Mutual Funds",
          provider: "Manual Workbook",
          instrumentName: fundName,
          assetClass: "mutual_fund",
          currency: "INR",
          quantity: parseNumber(pick(record, ["units"])),
          investedAmount,
          currentValue,
          pnlAmount: parseNumber(pick(record, ["p&l rs", "p&l"])),
          pnlPercent: parseNumber(pick(record, ["p&l %"])),
          metadata: {
            sourceSheet: "Mutual Funds",
            amcName: pick(record, ["amc name"]),
            category: pick(record, ["category"]),
            subCategory: pick(record, ["sub-category"]),
            planType: pick(record, ["plan type"]),
            optionType: pick(record, ["option type"]),
            nav: parseNumber(pick(record, ["nav rs", "nav"])),
            weight: parseNumber(pick(record, ["weight %"])),
            xirr: parseNumber(pick(record, ["xirr %", "xirr"])),
            investedSince: pick(record, ["invested since"]),
          },
        },
        {
          quantity: pick(record, ["units"]),
          investedAmount: pick(record, MUTUAL_FUNDS_COLUMNS["Invested Amount"]),
          currentValue: pick(record, MUTUAL_FUNDS_COLUMNS["Current Value"]),
          pnlAmount: pick(record, ["p&l rs", "p&l"]),
        },
      ),
    ];
  });
}

const NPS_COLUMNS = {
  Value: ["value", "current value"],
  Contribution: ["contribution", "invested amount", "investment amount"],
} satisfies RequiredColumns;

function parseNps(
  workbook: XLSX.WorkBook,
  initialDate?: string,
): NormalizedHoldingRow[] {
  const rows = workbookRows(workbook, "NPS");
  if (rows.length === 0) return [];

  const headers = rows[0] ?? [];
  requireColumns(headers, NPS_COLUMNS, "NPS");

  let sourceDate = initialDate;
  const parsed: NormalizedHoldingRow[] = [];

  for (const row of rows.slice(1)) {
    const record = objectFromRow(headers, row);
    const currentValue = parseNumber(pick(record, NPS_COLUMNS.Value));
    const investedAmount = parseNumber(pick(record, NPS_COLUMNS.Contribution));

    // NPS rows have no name column, so a row carrying either amount is data,
    // not a date separator.
    const hasAmount =
      currentValue !== undefined || investedAmount !== undefined;
    const date = hasAmount ? undefined : toIsoDate(row[0]);
    if (date) {
      sourceDate = date;
      continue;
    }

    if (!hasAmount) continue;
    if (!sourceDate) continue;
    if (currentValue === undefined || investedAmount === undefined) {
      throw new Error(
        `NPS sheet row is missing a required value (Value or Contribution) for date ${sourceDate}`,
      );
    }

    const pnlAmount = parseNumber(pick(record, ["gain/loss", "p&l", "pnl"]));
    parsed.push(
      withSourceDecimals(
        {
          kind: "holding",
          sourceType: "investment_portfolio_xlsx",
          sourceDate,
          accountName: "NPS",
          provider: "NPS",
          instrumentName: "NPS",
          assetClass: "nps",
          currency: "INR",
          investedAmount,
          currentValue,
          pnlAmount,
          pnlPercent:
            investedAmount === 0 || pnlAmount === undefined
              ? undefined
              : (pnlAmount / investedAmount) * 100,
          metadata: {
            sourceSheet: NPS_SOURCE_SHEET,
            contributions: parseNumber(
              pick(record, ["count", "contributions"]),
            ),
            withdrawals: parseNumber(
              pick(record, ["withdrawals", "withdrawal"]),
            ),
            charges: parseNumber(pick(record, ["charges"])),
            xirr: parseNumber(pick(record, ["xirr", "xirr %"])),
          },
        },
        {
          investedAmount: pick(record, NPS_COLUMNS.Contribution),
          currentValue: pick(record, NPS_COLUMNS.Value),
          pnlAmount: pick(record, ["gain/loss", "p&l", "pnl"]),
        },
      ),
    );
  }

  return parsed;
}

function parseUlips(
  workbook: XLSX.WorkBook,
  initialDate?: string,
): NormalizedHoldingRow[] {
  return parseSimpleSectionHoldings({
    rows: workbookRows(workbook, "ULIPS"),
    initialDate,
    accountName: "ULIPs",
    assetClass: "ulip",
    currency: "INR",
    sourceSheet: "ULIPS",
    currentAliases: ["current value"],
  });
}

function parseCrypto(
  workbook: XLSX.WorkBook,
  initialDate?: string,
): NormalizedHoldingRow[] {
  return parseSimpleSectionHoldings({
    rows: workbookRows(workbook, "Crypto"),
    initialDate,
    accountName: "Crypto",
    assetClass: "crypto",
    // The Crypto sheet's Invested/Total Asset Value columns are rupee amounts;
    // only the Units column is denominated in the coin. Tagging these rows
    // OTHER made INR totals depend on unsupported currencies passing through.
    currency: "INR",
    sourceSheet: "Crypto",
    quantityAliases: ["units"],
    currentAliases: ["total asset value"],
  });
}

function parseUsStocks(
  workbook: XLSX.WorkBook,
  initialDate?: string,
): NormalizedHoldingRow[] {
  return parseSimpleSectionHoldings({
    rows: workbookRows(workbook, "US stocks"),
    initialDate,
    accountName: "US Stocks",
    assetClass: "us_stock",
    currency: "USD",
    sourceSheet: "US stocks",
    quantityAliases: ["quantity"],
    currentAliases: ["current value"],
    pnlPercentAliases: ["%"],
    symbolFromName: true,
  });
}

function parseSimpleSectionHoldings({
  rows,
  initialDate,
  accountName,
  assetClass,
  currency,
  sourceSheet,
  quantityAliases,
  currentAliases,
  pnlPercentAliases,
  symbolFromName,
}: {
  rows: unknown[][];
  initialDate?: string;
  accountName: string;
  assetClass: AssetClass;
  currency: Currency;
  sourceSheet: string;
  quantityAliases?: string[];
  currentAliases: string[];
  pnlPercentAliases?: string[];
  symbolFromName?: boolean;
}): NormalizedHoldingRow[] {
  if (rows.length === 0) return [];
  const nameAliases = ["name"];
  const investedAliases = ["invested"];
  const pnlAliases = ["returns"];

  const headers = rows[0] ?? [];
  requireColumns(
    headers,
    {
      Name: nameAliases,
      Invested: investedAliases,
      "Current Value": currentAliases,
    },
    sourceSheet,
  );

  let sourceDate = initialDate;
  return rows.slice(1).flatMap((row) => {
    const record = objectFromRow(headers, row);
    const instrumentName = toStringValue(pick(record, nameAliases)).trim();

    const date = sectionDate(row);
    if (date) {
      sourceDate = date;
      return [];
    }

    if (!instrumentName || instrumentName.toLowerCase() === "total") return [];

    const investedAmount = parseNumber(pick(record, investedAliases));
    const currentValue = parseNumber(pick(record, currentAliases));
    if (investedAmount === undefined && currentValue === undefined) return [];
    if (investedAmount === undefined || currentValue === undefined) {
      throw new Error(
        `${sourceSheet} sheet row for "${instrumentName}" is missing a required value (Invested or Current Value)`,
      );
    }

    if (investedAmount === 0 && currentValue === 0) return [];

    return [
      withSourceDecimals(
        {
          kind: "holding",
          sourceType: "investment_portfolio_xlsx",
          sourceDate,
          accountName,
          provider: "Manual Workbook",
          instrumentName,
          symbol: symbolFromName ? instrumentName : undefined,
          assetClass,
          currency,
          quantity: quantityAliases
            ? parseNumber(pick(record, quantityAliases))
            : undefined,
          investedAmount,
          currentValue,
          pnlAmount: parseNumber(pick(record, pnlAliases)),
          pnlPercent: pnlPercentAliases
            ? parseNumber(pick(record, pnlPercentAliases))
            : undefined,
          metadata: { sourceSheet },
        },
        {
          quantity: quantityAliases ? pick(record, quantityAliases) : undefined,
          investedAmount: pick(record, investedAliases),
          currentValue: pick(record, currentAliases),
          pnlAmount: pick(record, pnlAliases),
        },
      ),
    ];
  });
}

function sectionDate(row: unknown[]) {
  // A date marker can occupy the name column. A first-column price or
  // instrument can also look like a date, but will have values beside it.
  const first = row[0];

  if (
    !(first instanceof Date) &&
    (typeof first !== "string" || /^\s*\d+\s*$/.test(first))
  )
    return undefined;
  if (row.some((cell, index) => index > 0 && toStringValue(cell).trim()))
    return undefined;

  return toIsoDate(first);
}

function firstPortfolioDate(
  rows: unknown[][],
  headers: unknown[],
): string | undefined {
  for (const row of rows) {
    const record = objectFromRow(headers, row);
    const date = toIsoDate(record.date);
    if (date) return date;
  }
  return undefined;
}

function dedupeHoldingRows(
  rows: NormalizedHoldingRow[],
  preserveDecimalMeaning: boolean,
): {
  rows: NormalizedHoldingRow[];
  warnings: string[];
} {
  const byKey = new Map<string, NormalizedHoldingRow>();
  const warnings: string[] = [];

  for (const row of rows) {
    const existing = byKey.get(holdingDedupeKey(row));
    if (!existing) {
      byKey.set(holdingDedupeKey(row), row);
      continue;
    }

    if (sameHoldingAmounts(existing, row, preserveDecimalMeaning)) {
      byKey.set(holdingDedupeKey(row), richerHolding(existing, row));
      continue;
    }

    warnings.push(
      `Conflicting duplicate holding ignored for ${row.instrumentName} in ${toStringValue(
        row.metadata.sourceSheet ?? "unknown sheet",
      )} on ${row.sourceDate ?? "unknown date"}`,
    );
  }

  return { rows: [...byKey.values()], warnings };
}

function holdingDedupeKey(row: NormalizedHoldingRow): string {
  const keyParts = [
    row.sourceType,
    row.metadata.sourceSheet,
    row.accountName,
    row.provider,
    row.assetClass,
    row.currency,
    row.sourceDate,
    row.symbol?.trim().toUpperCase() || row.instrumentName.trim().toUpperCase(),
  ];
  return keyParts.map(toStringValue).join("|");
}

function sameHoldingAmounts(
  left: NormalizedHoldingRow,
  right: NormalizedHoldingRow,
  preserveDecimalMeaning: boolean,
): boolean {
  if (preserveDecimalMeaning) {
    const leftCells = getSourceDecimals(left);
    const rightCells = getSourceDecimals(right);
    for (const field of [
      "quantity",
      "investedAmount",
      "currentValue",
      "pnlAmount",
    ] as const) {
      const leftValue = parseSourceDecimal(leftCells?.[field]) ?? left[field];
      const rightValue =
        parseSourceDecimal(rightCells?.[field]) ?? right[field];
      if (String(leftValue) !== String(rightValue)) return false;
    }
  }

  return (
    sameNumber(left.quantity, right.quantity) &&
    sameNumber(left.investedAmount, right.investedAmount) &&
    sameNumber(left.currentValue, right.currentValue) &&
    sameNumber(left.pnlAmount, right.pnlAmount) &&
    sameNumber(left.pnlPercent, right.pnlPercent)
  );
}

function sameNumber(left?: number, right?: number): boolean {
  if (left === undefined && right === undefined) return true;
  if (left === undefined || right === undefined) return false;
  return Math.abs(left - right) < 0.000001;
}

function richerHolding(
  left: NormalizedHoldingRow,
  right: NormalizedHoldingRow,
): NormalizedHoldingRow {
  return holdingCompletenessScore(right) > holdingCompletenessScore(left)
    ? right
    : left;
}

function holdingCompletenessScore(row: NormalizedHoldingRow): number {
  return [
    row.symbol,
    row.isin,
    row.quantity,
    row.pnlAmount,
    row.pnlPercent,
    ...Object.values(row.metadata),
  ].filter((value) => value !== undefined && value !== null && value !== "")
    .length;
}
