const assert = require("node:assert/strict");
const { test } = require("node:test");
const postgres = require("postgres");
const {
  largestBatchSummary,
  largestHouseholdSummary,
} = require("./inventory-postgres.cjs");

const holding = {
  kind: "holding",
  sourceDate: "2025-06-01",
  provider: "Test",
  accountName: "Account",
  assetClass: "us_stock",
  currency: "USD",
  metadata: {},
  instrumentName: "123",
};
const rows = [
  { ...holding, symbol: "123" },
  holding,
  { ...holding, symbol: "  " },
  { ...holding, symbol: "  ", instrumentName: "Second" },
  { ...holding, symbol: "123", metadata: { sourceSheet: "Other" } },
];

test("parsed inventory distinguishes numeric symbols, fallback names and source sheets", () => {
  require("tsx/cjs");
  const { profileParsedSource } = require("./parse-source-file.ts");
  const result = profileParsedSource({
    rows,
    sourceType: "manual_snapshot",
    parserVersion: "1",
    warnings: [],
  });
  assert.equal(result.distinctInstruments, 3);
  assert.equal(result.projectedReadModelWrites, 8);
});

test(
  "SQL inventory counts detail keys and sums household facts with and without declarations",
  { skip: !process.env.ROLLBACK_TEST_DATABASE_URL },
  async () => {
    const url = new URL(process.env.ROLLBACK_TEST_DATABASE_URL);
    assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
    assert.match(url.pathname, /^\/investment_sync_rollback_[a-z0-9_]+$/);
    url.pathname = "/postgres";
    const sql = postgres(url.href, { max: 1 });
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`
        create temp table households(id int);
        create temp table accounts(household_id int);
        create temp table import_batches(id int,household_id int,source_type text);
        create temp table import_rows(id serial,import_batch_id int,normalized_payload jsonb);
        create temp table holding_snapshots(household_id int,instrument_id int);
        create temp table transactions(household_id int,instrument_id int);
        create temp table portfolio_valuations(household_id int);
        insert into households values(1);
        insert into import_batches values(1,1,'manual_snapshot');
        insert into holding_snapshots values(1,1),(1,2);
        insert into transactions values(1,1);
        insert into portfolio_valuations values(1);`);
        for (const row of rows)
          await tx`insert into import_rows(import_batch_id,normalized_payload) values(1,${tx.json(row)})`;
        const profile = await largestBatchSummary(tx, "fixture");
        assert.equal(profile.distinctInstruments, 3);
        assert.equal(profile.projectedReadModelWritesLowerBound, 8);
        assert.equal((await largestHouseholdSummary(tx, false)).factRows, 4);
        await tx.unsafe(
          "create temp table source_snapshots(household_id int); insert into source_snapshots values(1)",
        );
        assert.equal((await largestHouseholdSummary(tx, true)).factRows, 5);
      });
    } finally {
      await sql.end();
    }
  },
);
