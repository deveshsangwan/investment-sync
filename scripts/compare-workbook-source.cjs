const fs = require("node:fs");
const path = require("node:path");
const XLSX = require("../packages/importers/node_modules/xlsx");
const postgres = require("../packages/db/node_modules/postgres");

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

async function main() {
  const [, , workbookPath, householdId] = process.argv;
  if (!workbookPath || !householdId) {
    throw new Error(
      "Usage: node scripts/compare-workbook-source.cjs <workbook.xlsx> <household-id>",
    );
  }

  loadEnvFile(path.resolve(process.cwd(), ".env.local"));
  loadEnvFile(path.resolve(process.cwd(), "apps/web/.env.local"));
  loadEnvFile(path.resolve(process.cwd(), "packages/db/.env.local"));

  const sql = postgres(process.env.DATABASE_URL, {
    max: 1,
    prepare: false,
  });

  try {
    const db = await loadCurrentDbHoldings(sql, householdId);
    printComparison(workbookPath, db);
  } finally {
    await sql.end();
  }
}

function printComparison(workbookPath, db) {
  const file = parseWorkbook(workbookPath);
  const currentComparison = compareHoldings(
    file.currentHoldings,
    db.currentHoldings,
  );
  const historicalComparison = compareHistoricalSnapshots(
    file.allHoldings,
    db.historicalHoldings,
  );

  console.log(
    JSON.stringify(
      {
        file: {
          path: workbookPath,
          currentCount: file.currentHoldings.length,
          historicalSnapshotCount: file.allHoldings.length,
          currentByClass: summarizeByClass(file.currentHoldings),
          latestDateBySheet: file.latestDateBySheet,
        },
        db: {
          currentCount: db.currentHoldings.length,
          historicalSnapshotCount: db.historicalHoldings.length,
          currentByClass: summarizeByClass(db.currentHoldings),
        },
        currentComparison,
        historicalComparison,
      },
      null,
      2,
    ),
  );
}

function parseWorkbook(filePath) {
  const workbook = XLSX.read(fs.readFileSync(filePath), { cellDates: true });
  const rows = (sheetName) =>
    XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1,
      raw: true,
      defval: "",
    });

  const initialDate = firstPortfolioDate(rows("Investment Portfolio"));
  const allHoldings = [];

  const add = (holding) => {
    holding.accountName =
      {
        "Stock Investments": "Indian Stocks",
        ULIPS: "ULIPs",
        "US stocks": "US Stocks",
      }[holding.sheet] ?? holding.sheet;
    holding.provider = holding.assetClass === "nps" ? "NPS" : "Manual Workbook";
    const key = canonicalKey(holding);
    allHoldings.push({ ...holding, key });
  };

  parseBlockSheet(rows("Stock Investments"), initialDate, add, {
    sheet: "Stock Investments",
    assetClass: "indian_stock",
    currency: "INR",
    nameColumn: 0,
    quantityColumn: 2,
    investedColumn: 6,
    currentColumn: 7,
    symbolFromName: true,
  });
  parseBlockSheet(rows("Mutual Funds"), initialDate, add, {
    sheet: "Mutual Funds",
    assetClass: "mutual_fund",
    currency: "INR",
    nameColumn: 0,
    quantityColumn: 7,
    investedColumn: 8,
    currentColumn: 9,
  });
  parseBlockSheet(rows("ULIPS"), initialDate, add, {
    sheet: "ULIPS",
    assetClass: "ulip",
    currency: "INR",
    nameColumn: 0,
    investedColumn: 1,
    currentColumn: 3,
  });
  parseBlockSheet(rows("Crypto"), initialDate, add, {
    sheet: "Crypto",
    assetClass: "crypto",
    currency: "INR",
    nameColumn: 0,
    quantityColumn: 1,
    investedColumn: 2,
    currentColumn: 4,
  });
  parseBlockSheet(rows("US stocks"), initialDate, add, {
    sheet: "US stocks",
    assetClass: "us_stock",
    currency: "USD",
    nameColumn: 0,
    quantityColumn: 1,
    investedColumn: 3,
    currentColumn: 2,
    symbolFromName: true,
  });

  let npsDate = initialDate;
  const [headers = [], ...nps] = rows("NPS");
  const columns = headers.map((cell) => String(cell).trim().toLowerCase());
  const value = columns.findIndex((label) =>
    ["value", "current value"].includes(label),
  );
  const contribution = columns.findIndex((label) =>
    ["contribution", "invested amount", "investment amount"].includes(label),
  );
  if (nps.length && (value < 0 || contribution < 0))
    throw new Error("Missing NPS value or contribution column");

  for (const row of nps) {
    const current = parseNumber(row[value]);
    const invested = parseNumber(row[contribution]);
    if (current === undefined && invested === undefined) {
      npsDate = toIsoDate(row[0]) ?? npsDate;
      continue;
    }
    if (npsDate && current !== undefined && invested !== undefined) {
      add({
        sheet: "NPS",
        date: npsDate,
        assetClass: "nps",
        currency: "INR",
        name: "NPS",
        invested,
        current,
      });
    }
  }

  const latestDateBySheet = new Map();
  for (const holding of allHoldings) {
    const current = latestDateBySheet.get(holding.sheet);
    if (!current || holding.date > current) {
      latestDateBySheet.set(holding.sheet, holding.date);
    }
  }

  const currentHoldings = allHoldings
    .filter((holding) => holding.date === latestDateBySheet.get(holding.sheet))
    .sort((a, b) => a.key.localeCompare(b.key));

  return {
    allHoldings,
    currentHoldings,
    latestDateBySheet: Object.fromEntries(latestDateBySheet),
  };
}

function parseBlockSheet(rows, initialDate, add, options) {
  let date = initialDate;
  for (const row of rows.slice(1)) {
    const rowDate = toIsoDate(row[0]);
    if (rowDate) {
      date = rowDate;
      continue;
    }

    const name = String(row[options.nameColumn] ?? "").trim();
    if (!name || ["total", "stocks/etfs"].includes(name.toLowerCase())) {
      continue;
    }

    const invested = parseNumber(row[options.investedColumn]) ?? 0;
    const current = parseNumber(row[options.currentColumn]) ?? 0;
    if (invested === 0 && current === 0) continue;

    add({
      sheet: options.sheet,
      date,
      assetClass: options.assetClass,
      currency: options.currency,
      name,
      symbol: options.symbolFromName ? name : undefined,
      quantity:
        options.quantityColumn === undefined
          ? undefined
          : parseNumber(row[options.quantityColumn]),
      invested,
      current,
    });
  }
}

async function loadCurrentDbHoldings(sql, householdId) {
  const rows = await sql`
    select
      hs.id, hs.account_id,
      hs.snapshot_date,
      a.name as account_name,
      a.provider,
      i.name as instrument_name,
      i.symbol,
      i.asset_class,
      hs.currency,
      hs.quantity,
      hs.invested_amount,
      hs.current_value,
      hs.source_payload
    from holding_snapshots hs
    inner join accounts a on hs.account_id = a.id
    inner join instruments i on hs.instrument_id = i.id
    where hs.household_id = ${householdId} and a.household_id = hs.household_id and not (
      coalesce(hs.source_payload->>'isAggregate', 'false') = 'true'
      or coalesce(hs.source_payload->>'sourceSheet', '') = 'Investment Portfolio'
      or i.name ilike '% Summary'
    )
    order by hs.snapshot_date desc
  `;
  const historicalHoldings = rows.map((row) => ({
    id: row.id,
    accountId: row.account_id,
    key: canonicalKey({
      accountName: row.account_name,
      provider: row.provider,
      assetClass: row.asset_class,
      symbol: row.symbol,
      name: row.instrument_name,
      currency: row.currency,
    }),
    date: toIsoDate(row.snapshot_date),
    assetClass: row.asset_class,
    currency: row.currency,
    name: row.instrument_name,
    symbol: row.symbol,
    quantity: row.quantity === null ? undefined : Number(row.quantity),
    invested: Number(row.invested_amount),
    current: Number(row.current_value),
    provider: row.provider,
    source: row.source_payload?.sourceSheet ?? null,
  }));

  const latestDateBySourceGroup = new Map();
  for (const holding of historicalHoldings) {
    const key = sourceGroupKey(holding);
    if (!latestDateBySourceGroup.has(key))
      latestDateBySourceGroup.set(key, holding.date);
  }

  const currentHoldings = historicalHoldings.filter(
    (holding) =>
      holding.date === latestDateBySourceGroup.get(sourceGroupKey(holding)),
  );
  return { historicalHoldings, currentHoldings };
}

function compareHoldings(fileHoldings, dbHoldings) {
  const remaining = Map.groupBy(dbHoldings, (holding) => holding.key);
  const missingInDb = [];
  const mismatched = [];

  for (const fileHolding of fileHoldings) {
    const { key } = fileHolding;
    const candidates = remaining.get(key);
    if (!candidates?.length) {
      missingInDb.push(fileHolding);
      continue;
    }

    const match = candidates.findIndex(
      (holding) => Object.keys(differences(fileHolding, holding)).length === 0,
    );
    if (match >= 0) {
      candidates.splice(match, 1);
      continue;
    }
    missingInDb.push(fileHolding);
  }

  // Pair mismatches only after consuming exact matches, regardless of input order.
  const unmatched = [];
  for (const holding of missingInDb) {
    const candidate = remaining.get(holding.key)?.pop();
    if (!candidate) {
      unmatched.push(holding);
      continue;
    }
    const { key, name, symbol, assetClass } = holding;
    mismatched.push({
      key,
      name,
      symbol,
      assetClass,
      diffs: differences(holding, candidate),
    });
  }

  const extraInDb = [...remaining.values()].flat();
  return {
    missingInDbCount: unmatched.length,
    extraInDbCount: extraInDb.length,
    mismatchedCount: mismatched.length,
    missingInDb: unmatched,
    extraInDb,
    mismatched,
  };
}

function differences(fileHolding, dbHolding) {
  const diffs = {};
  if (
    fileHolding.quantity !== undefined &&
    dbHolding.quantity !== undefined &&
    !sameNumber(fileHolding.quantity, dbHolding.quantity, 0.000001)
  ) {
    diffs.quantity = { file: fileHolding.quantity, db: dbHolding.quantity };
  }
  if (!sameNumber(fileHolding.invested, dbHolding.invested, 0.02)) {
    diffs.invested = { file: fileHolding.invested, db: dbHolding.invested };
  }
  if (!sameNumber(fileHolding.current, dbHolding.current, 0.02)) {
    diffs.current = { file: fileHolding.current, db: dbHolding.current };
  }
  if (fileHolding.date !== dbHolding.date) {
    diffs.date = {
      file: fileHolding.date,
      db: dbHolding.date,
      provider: dbHolding.provider,
      source: dbHolding.source,
    };
  }

  return diffs;
}

function compareHistoricalSnapshots(fileHoldings, dbHoldings) {
  const available = new Map();
  for (const holding of dbHoldings) {
    const key = snapshotKey(holding);
    available.set(key, (available.get(key) ?? 0) + 1);
  }
  const missing = fileHoldings.filter((holding) => {
    const key = snapshotKey(holding);
    const count = available.get(key);
    if (!count) return true;

    available.set(key, count - 1);
    return false;
  });
  return {
    missingHistoricalSnapshotsInDb: missing.slice(0, 100),
    missingHistoricalSnapshotsInDbCount: missing.length,
    extraHistoricalSnapshotsInDbCount:
      dbHoldings.length - (fileHoldings.length - missing.length),
  };
}

function snapshotKey(holding) {
  return [
    holding.key,
    holding.date,
    roundKey(holding.quantity),
    roundKey(holding.invested),
    roundKey(holding.current),
  ].join("|");
}

function roundKey(value) {
  return value === undefined ? "" : Number(value).toFixed(2);
}

function firstPortfolioDate(rows) {
  for (const row of rows.slice(1)) {
    const date = toIsoDate(row[0]);
    if (date) return date;
  }
}

function sourceGroupKey(holding) {
  return JSON.stringify([
    holding.accountId,
    holding.assetClass,
    holding.currency,
    holding.source,
  ]);
}

function canonicalKey(holding) {
  return JSON.stringify([
    holding.accountName,
    holding.provider,
    holding.assetClass,
    holding.symbol?.trim().toUpperCase() || holding.name.trim().toUpperCase(),
    holding.currency,
  ]);
}

function summarizeByClass(holdings) {
  return holdings.reduce((summary, holding) => {
    summary[holding.assetClass] = (summary[holding.assetClass] ?? 0) + 1;
    return summary;
  }, {});
}

function parseNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[₹$,\s]/g, "");
  if (!cleaned) return undefined;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function sameNumber(left, right, tolerance) {
  return Math.abs(Number(left) - Number(right)) <= tolerance;
}

function toIsoDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? undefined
    : parsed.toISOString().slice(0, 10);
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 0) continue;
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed
      .slice(separator + 1)
      .trim()
      .replace(/^['"]|['"]$/g, "");
    process.env[key] ??= value;
  }
}

module.exports = {
  parseWorkbook,
  compareHoldings,
  compareHistoricalSnapshots,
  loadCurrentDbHoldings,
};
