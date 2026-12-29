import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import postgres from "postgres";
import XLSX from "../../importers/node_modules/xlsx/xlsx.js";
import {
  parseWorkbook,
  compareHoldings,
  compareHistoricalSnapshots,
  loadCurrentDbHoldings,
} from "../../../scripts/compare-workbook-source.cjs";

it("reads numeric NPS balances, skips headers and keys crypto in INR", () => {
  const dir = mkdtempSync(join(tmpdir(), "compare-workbook-"));
  try {
    const path = join(dir, "input.xlsx");
    const workbook = XLSX.utils.book_new();
    for (const [sheet, rows] of Object.entries({
      "Investment Portfolio": [["Date"], ["2025-05-01"]],
      NPS: [
        ["Value", "Count", "Contribution"],
        [1100, 1, 1000],
        ["2025-05-02"],
        [1200, 2, 1050],
      ],
      Crypto: [
        ["Name", "Units", "Invested", "", "Total Asset Value"],
        ["BTC", 1, 100, "", 110],
      ],
    })) {
      XLSX.utils.book_append_sheet(
        workbook,
        XLSX.utils.aoa_to_sheet(rows),
        sheet,
      );
    }
    XLSX.writeFile(workbook, path);
    expect(parseWorkbook(path).allHoldings).toMatchObject([
      { sheet: "Crypto", currency: "INR", current: 110 },
      { sheet: "NPS", date: "2025-05-01", current: 1100, invested: 1000 },
      { sheet: "NPS", date: "2025-05-02", current: 1200, invested: 1050 },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("counts each duplicate in both directions and pairs exact balances before reporting mismatches", () => {
  const row = { key: "ABC", date: "2025-01-01", current: 1, invested: 1 };
  const second = { ...row, current: 2 };
  expect(
    compareHistoricalSnapshots([row, row], [row])
      .missingHistoricalSnapshotsInDbCount,
  ).toBe(1);
  expect(
    compareHistoricalSnapshots([row], [row, row])
      .extraHistoricalSnapshotsInDbCount,
  ).toBe(1);
  expect(compareHoldings([second, row], [row])).toMatchObject({
    missingInDb: [second],
    mismatched: [],
  });
  expect(compareHoldings([row], [row, row])).toMatchObject({
    extraInDb: [row],
  });
});

it.skipIf(!process.env.TEST_DATABASE_URL)(
  "isolates households and retains same-symbol positions in different accounts",
  async () => {
    const sql = postgres(process.env.TEST_DATABASE_URL);
    const rollback = new Error("discard workbook fixtures");
    try {
      const rehearsal = sql.begin(async (tx) => {
        const [instrument] =
          await tx`insert into instruments (name,asset_class,currency) values ('BTC','crypto','INR') returning id`;
        const ids = [];
        for (const name of ["A", "B"]) {
          const [user] =
            await tx`insert into users (clerk_user_id) values (${randomUUID()}) returning id`;
          const [house] =
            await tx`insert into households (owner_user_id,name) values (${user.id},${name}) returning id`;
          ids.push(house.id);
          for (const provider of ["Manual Workbook", "Other"]) {
            const [account] =
              await tx`insert into accounts (name,provider,account_type,household_id) values ('Crypto',${provider},'crypto',${house.id}) returning id`;
            await tx`insert into holding_snapshots (household_id,account_id,instrument_id,snapshot_date,invested_amount,current_value)
            values (${house.id},${account.id},${instrument.id},'2025-01-01',100,${name === "A" ? 110 : 500})`;
          }
        }
        const { currentHoldings, historicalHoldings } =
          await loadCurrentDbHoldings(tx, ids[0]);
        expect(historicalHoldings.map((row) => row.current)).toEqual([
          110, 110,
        ]);
        expect(new Set(currentHoldings.map((row) => row.key)).size).toBe(2);
        throw rollback;
      });
      await expect(rehearsal).rejects.toBe(rollback);
    } finally {
      await sql.end();
    }
  },
);
