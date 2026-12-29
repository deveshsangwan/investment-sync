const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const fixtureScript = path.join(__dirname, "generate-rehearsal-fixture.ts");
const tsxCli = require.resolve("tsx/cli");

test("generated migration fixtures refuse remote and ordinary local databases", () => {
  for (const databaseUrl of [
    "postgresql://generated@production.example.test/investment_sync_migration_source",
    "postgresql://generated@127.0.0.1/investment_sync_dev",
    "https://127.0.0.1/investment_sync_migration_source",
  ]) {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "migration-fixture-guard-"),
    );

    try {
      const envFile = path.join(directory, "database.env");
      fs.writeFileSync(envFile, `DATABASE_URL=${databaseUrl}\n`, {
        mode: 0o600,
      });
      const result = spawnSync(
        process.execPath,
        [tsxCli, fixtureScript, "--env-file", envFile, "--run-id", "generated"],
        {
          cwd: directory,
          env: { PATH: process.env.PATH },
          encoding: "utf8",
          timeout: 10_000,
        },
      );

      assert.equal(result.status, 1);
      assert.match(result.stderr, /Generated fixture creation failed/);
      assert.equal(fs.existsSync(path.join(directory, ".migration")), false);
      assert.equal(result.stdout, "");
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("fixture arguments reject unsafe run IDs before reading credentials", () => {
  require("tsx/cjs");
  const { fixtureArguments } = require("./generate-rehearsal-fixture.ts");
  const args = ["--env-file", "database.env", "--run-id"];
  assert.throws(
    () => fixtureArguments([...args, "../../outside"]),
    /filesystem-safe --run-id/,
  );
  assert.throws(
    () => fixtureArguments(["--run-id", "generated"]),
    /explicit --env-file/,
  );
  assert.deepEqual(fixtureArguments([...args, "generated"]), {
    envFile: "database.env",
    runId: "generated",
  });
});

test(
  "rehearsal persists an empty declaration, binds its manifest and exports populated historical SQL",
  { skip: !process.env.ROLLBACK_TEST_DATABASE_URL, timeout: 60_000 },
  async () => {
    require("tsx/cjs");
    const postgres = require("postgres");
    const { extractSnapshot } = require("./export-snapshot.cjs");
    const { collectLegacyViews } = require("./legacy-views.ts");
    const url = new URL(process.env.ROLLBACK_TEST_DATABASE_URL);
    assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
    assert.match(url.pathname, /^\/investment_sync_rollback_[a-z0-9_]+$/);
    const database = `investment_sync_migration_fixture_${process.pid}`;
    url.pathname = "/postgres";
    const admin = postgres(url.href, { max: 1 });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rehearsal-"));
    const runId = "generated";
    const envFile = path.join(dir, "fixture.env");
    const generate = () =>
      spawnSync(
        process.execPath,
        [tsxCli, fixtureScript, "--env-file", envFile, "--run-id", runId],
        {
          cwd: dir,
          env: { PATH: process.env.PATH },
          encoding: "utf8",
          timeout: 15_000,
        },
      );
    let sql;
    try {
      await admin.unsafe(`create database "${database}"`);
      url.pathname = `/${database}`;
      sql = postgres(url.href, { max: 1 });
      fs.writeFileSync(envFile, `DATABASE_URL=${url.href}\n`, { mode: 0o600 });
      const generated = generate();
      assert.equal(generated.status, 0, generated.stderr);
      const rows = await sql`
      select b.status, r.is_committed, s.source_sequence = b.source_sequence as same_sequence
      from import_batches b join import_rows r on r.import_batch_id=b.id
      join source_snapshots s on s.import_batch_id=b.id and s.row_number=r.row_number
      where b.original_file_name='empty-complete-source.csv'`;
      assert.deepEqual(Array.from(rows), [
        { status: "committed", is_committed: true, same_sequence: true },
      ]);
      const reused = generate();
      assert.equal(reused.status, 0, reused.stderr);
      assert.equal(JSON.parse(reused.stdout).reused, true);
      const file = path.join(dir, ".migration", runId, "fixture-files.json");
      const files = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const changed of [
        [],
        [{ ...files[0], storagePath: "swapped" }, ...files.slice(1)],
      ]) {
        fs.writeFileSync(file, JSON.stringify(changed));
        assert.equal(generate().status, 1);
      }
      await sql`update currency_rates set fetched_at='2026-11-01T00:00:00Z'`;
      await sql`drop table source_snapshots`;
      await sql`alter table import_batches drop column source_sequence`;
      const historical = await extractSnapshot({
        environment: { DATABASE_URL: url.href },
        sourceKind: "synthetic",
        runId,
        evaluationTime: "2026-11-01T00:00:00Z",
        collectViews: collectLegacyViews,
        syntheticFiles: new Map(),
      });
      assert.equal(historical.schemaVersion, 1);
      assert.equal(historical.evaluationTime, "2026-11-01T00:00:00.000Z");
      assert.equal(historical.views.length, 3);
      assert.ok(
        historical.views.some(({ positions }) => positions.current?.length > 0),
      );
    } finally {
      if (sql) {
        await sql.end();
        await admin.unsafe(`drop database "${database}"`);
      }
      await admin.end();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
