const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const {
  createRollbackFixture,
  appendCommittedBatch,
  CREATED_AT,
  sourceDeclaration,
} = require("./rollback-fixtures.cjs");
const {
  prepareDatabase,
  runDrizzleMigration,
  verifySemanticViews,
} = require("./rehearse-rollback.cjs");
const { buildReverseReplayPlan } = require("./reverse-replay.cjs");
const {
  TABLE_COLUMNS,
  applyReverseReplay,
  digest,
  readSqlTables,
  verifyBeforeWrites,
} = require("./reverse-replay-postgres.cjs");

const databaseUrl = process.env.ROLLBACK_TEST_DATABASE_URL;

function testDatabaseName(purpose) {
  return `investment_sync_${purpose}_${randomUUID().replaceAll("-", "")}`;
}

async function withRollbackDatabase(databaseName, run) {
  const parsed = new URL(databaseUrl);
  assert.ok(
    ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname),
    "Rollback tests require local Postgres",
  );
  assert.match(parsed.pathname, /^\/investment_sync_rollback_[a-z0-9_]+$/);
  assert.match(
    databaseName,
    /^investment_sync_(rollback|migration)_[a-f0-9]{32}$/,
  );

  const postgres = createRequire(
    path.resolve(process.cwd(), "packages/db/package.json"),
  )("postgres");
  parsed.pathname = "/postgres";
  const admin = postgres(parsed.toString(), { max: 1, onnotice: () => {} });

  try {
    await admin.unsafe(`create database "${databaseName}"`);
    let sql;
    try {
      parsed.pathname = `/${databaseName}`;
      sql = postgres(parsed.toString(), {
        max: 1,
        onnotice: () => {},
        prepare: false,
        fetch_types: false,
      });
      await run({ sql, admin, parsed, postgres });
    } finally {
      if (sql) await sql.end();
      await admin.unsafe(`drop database "${databaseName}"`);
    }
  } finally {
    await admin.end();
  }
}

test(
  "semantic verification requires an existing database and cannot migrate or seed it",
  { skip: !databaseUrl },
  async () => {
    const { sourceSnapshot } = createRollbackFixture();
    const verify = (url) =>
      prepareDatabase(
        process.cwd(),
        { DATABASE_URL: url.toString() },
        sourceSnapshot,
        "semantic",
      );

    await withRollbackDatabase(
      testDatabaseName("rollback"),
      async ({ admin, parsed }) => {
        const missing = testDatabaseName("rollback");
        const url = new URL(parsed);
        url.pathname = `/${missing}`;

        await assert.rejects(verify(url), /existing database/);
        assert.equal(
          (await admin`select 1 from pg_database where datname = ${missing}`)
            .length,
          0,
        );

        const sql = await verify(parsed);
        try {
          assert.equal(
            (await sql`select 1 from pg_tables where schemaname = 'public'`)
              .length,
            0,
          );
          await assert.rejects(sql`create table unexpected_write (id int)`, {
            code: "25006",
          });
        } finally {
          await sql.end();
        }
      },
    );
  },
);

test(
  "a database name collision leaves the existing database intact",
  { skip: !databaseUrl },
  async () => {
    const name = testDatabaseName("rollback");
    await withRollbackDatabase(name, async ({ admin }) => {
      await assert.rejects(withRollbackDatabase(name, assert.fail), {
        code: "42P04",
      });
      const existing =
        await admin`select 1 from pg_database where datname = ${name}`;
      assert.equal(existing.length, 1);
    });
  },
);

test(
  "old Postgres schema replays expired rows and new identities atomically, reconciles exact facts, and refuses divergence",
  { skip: !databaseUrl },
  async () => {
    const fixture = createRollbackFixture();
    for (const account of fixture.targetSnapshot.tables.accounts)
      account.isArchived = true;
    appendCommittedBatch(
      fixture.targetSnapshot,
      "complete-empty-source",
      "household-old",
      "user-old",
      30,
      [sourceDeclaration()],
      Date.parse("2026-01-04T00:00:00Z"),
    );
    const databaseName = testDatabaseName("rollback");
    await withRollbackDatabase(databaseName, async (db) => {
      const { sql, admin, parsed, postgres } = db;
      const migrationDirectory = path.resolve(
        process.cwd(),
        "packages/db/drizzle",
      );
      for (const file of fs
        .readdirSync(migrationDirectory)
        .filter((name) => /^\d.*\.sql$/.test(name))
        .sort()) {
        await runDrizzleMigration(sql, path.join(migrationDirectory, file));
      }

      // PostgreSQL parses the fixture's JSON into its real numeric/date types.
      for (const table of Object.keys(TABLE_COLUMNS)) {
        if (!fixture.sourceSnapshot.tables[table].length) continue;
        await sql.unsafe(
          `insert into "${table}" select * from jsonb_populate_recordset(null::"${table}", $1::text::jsonb)`,
          [JSON.stringify(fixture.sourceSnapshot.tables[table])],
        );
      }

      await assertSemanticDriftDetected(sql, fixture);
      const before = await verifyBeforeWrites(
        sql,
        fixture.sourceSnapshot.tables,
      );
      assert.equal(before.unchanged, true);
      assert.equal(before.readOnlyTransaction, true);
      const identity = {
        name: databaseName,
        username: decodeURIComponent(parsed.username),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      };
      await sql.unsafe(
        "create temp table users as select * from public.users with no data",
      );
      const protectedBefore = await verifyBeforeWrites(
        sql,
        fixture.sourceSnapshot.tables,
        identity,
      );
      assert.equal(protectedBefore.readOnlyTransaction, true);
      await sql.unsafe("drop table pg_temp.users");
      await assert.rejects(
        verifyBeforeWrites(sql, fixture.sourceSnapshot.tables, {
          ...identity,
          name: "wrong_database",
        }),
        /expected recovery database/,
      );
      await assert.rejects(
        verifyBeforeWrites(sql, fixture.sourceSnapshot.tables, {
          ...identity,
          username: "wrong_role",
        }),
        /expected recovery database/,
      );
      await assert.rejects(
        verifyBeforeWrites(sql, fixture.sourceSnapshot.tables, {
          ...identity,
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        }),
        /scope expired/,
      );
      await assert.rejects(
        sql.begin(
          "isolation level repeatable read read only",
          async (transaction) => {
            await transaction.unsafe(
              "update public.users set email = 'generated-forbidden@example.invalid'",
            );
          },
        ),
        /read-only transaction/,
      );
      assert.equal(digest(await readSqlTables(sql)), before.sourceDigest);
      const plan = buildReverseReplayPlan(fixture);

      await assertReplayRejectsConcurrentCommit({
        postgres,
        databaseUrl: parsed.toString(),
        admin,
        plan,
        identity,
      });
      assert.equal(digest(await readSqlTables(sql)), before.sourceDigest);

      await sql.unsafe("create table public.generated_parent (id uuid)");
      await sql.unsafe(
        "alter table public.users inherit public.generated_parent",
      );
      await assert.rejects(
        applyReverseReplay(
          sql,
          { ...plan, sourceKind: "production" },
          identity,
        ),
        /custom database write behavior/,
      );
      assert.equal(digest(await readSqlTables(sql)), before.sourceDigest);
      await sql.unsafe(
        "alter table public.users no inherit public.generated_parent",
      );
      await sql.unsafe("drop table public.generated_parent");

      await sql.unsafe(
        "create function pg_temp.reject_replay() returns trigger language plpgsql as $$ begin raise exception 'synthetic interrupted write'; end $$",
      );
      await sql.unsafe(
        "create trigger reject_replay before insert on transactions for each row execute function pg_temp.reject_replay()",
      );
      await assert.rejects(
        applyReverseReplay(
          sql,
          { ...plan, sourceKind: "production" },
          identity,
        ),
        /custom database write behavior/,
      );
      await assert.rejects(
        applyReverseReplay(sql, plan),
        /synthetic interrupted write/,
      );
      assert.equal(digest(await readSqlTables(sql)), before.sourceDigest);
      await sql.unsafe("drop trigger reject_replay on transactions");

      const cli = prepareCliArtifacts(fixture, parsed.toString());
      const initialOutput = execFileSync(
        process.execPath,
        cli.arguments("before-writes", "false"),
        { encoding: "utf8" },
      );
      assert.match(initialOutput, /verification passed/);
      const initialReceipt = JSON.parse(
        fs.readFileSync(cli.receiptPath("before-writes"), "utf8"),
      );
      assert.equal(initialReceipt.verification.unchanged, true);
      assert.equal(initialReceipt.applicationRestored, false);
      assert.equal(
        fs.statSync(cli.receiptPath("before-writes")).mode & 0o777,
        0o600,
      );

      assert.equal(plan.tables.source_snapshots.length, 1);
      const applied = await applyReverseReplay(
        sql,
        { ...plan, sourceKind: "production" },
        identity,
      );
      assert.equal(applied.applied, true);
      assert.equal(applied.counts.households, 2);
      assert.equal(applied.counts.import_batches, 4);
      assert.equal(applied.counts.import_rows, 5);
      assert.equal(applied.counts.source_snapshots, 1);
      const actual = await readSqlTables(sql);
      assert.equal(digest(actual), plan.replayDigest);
      assert.equal(
        actual.users.find((row) => row.clerk_user_id === "synthetic_old")
          .created_at,
        CREATED_AT,
      );
      assert.equal(actual.transactions[0].amount, "2.125");
      assert.equal(actual.accounts.length, 2);
      assert.ok(
        actual.accounts.every((account) => account.is_archived === true),
      );
      assert.equal(actual.transactions[0].quantity, "0.125");
      assert.ok(
        actual.import_batches.every(
          (row) => row.storage_path === null && row.status === "committed",
        ),
      );
      assert.ok(actual.import_rows.every((row) => row.is_committed));

      const rerun = await applyReverseReplay(sql, plan);
      assert.equal(rerun.alreadyApplied, true);
      const afterOutput = execFileSync(
        process.execPath,
        cli.arguments("after-writes", "true"),
        { encoding: "utf8" },
      );
      assert.match(afterOutput, /verification passed/);
      const afterReceipt = JSON.parse(
        fs.readFileSync(cli.receiptPath("after-writes"), "utf8"),
      );
      assert.equal(afterReceipt.verification.alreadyApplied, true);
      assert.equal(afterReceipt.newCommittedBatches, 4);
      await assert.rejects(
        verifyBeforeWrites(sql, fixture.sourceSnapshot.tables),
        /differs from the frozen source/,
      );
      await sql`update users set email = 'unexpected@example.invalid' where clerk_user_id = 'synthetic_new'`;
      const divergentDigest = digest(await readSqlTables(sql));
      await assert.rejects(
        applyReverseReplay(sql, plan),
        /divergent Postgres data/,
      );
      assert.equal(digest(await readSqlTables(sql)), divergentDigest);
    });
  },
);

async function assertSemanticDriftDetected(sql, fixture) {
  const { tables } = fixture.sourceSnapshot;
  const evaluationTime = "2026-01-04T06:00:00Z";
  const rate = {
    base: "USD",
    quote: "INR",
    provider: "frankfurter",
    fetched_at: "2026-01-04T00:00:00Z",
    rate: "82.25",
  };
  const requests = [];
  const receipt = await verifySemanticViews(
    sql,
    { tables: { ...tables, currency_rates: [rate] } },
    fixture.targetSnapshot,
    {
      invoke: async (name, args) => {
        requests.push({ name, ...args });
        return JSON.stringify({ unexpected: "divergent target" });
      },
    },
    "synthetic-run",
    evaluationTime,
  );

  assert.ok(receipt.unexplainedDifferences > 0);
  assert.equal(receipt.householdCount, 1);
  assert.ok(requests.some((request) => request.view === "overview"));
  for (const request of requests) {
    assert.equal(request.name, "migrationViews:portfolioView");
    assert.equal(request.timelinePolicy, "legacySpot");
    assert.equal(request.quote.status, "stale");
    assert.equal(request.quote.rate, rate.rate);
  }
}

async function assertReplayRejectsConcurrentCommit({
  postgres,
  databaseUrl,
  admin,
  plan,
  identity,
}) {
  const writer = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  const replayer = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  const userId = randomUUID();
  let replayResult;

  try {
    const [{ pid }] = await replayer.unsafe("select pg_backend_pid() as pid");
    await writer.unsafe("begin");
    await writer.unsafe("lock table public.users in row exclusive mode");

    replayResult = applyReverseReplay(
      replayer,
      { ...plan, sourceKind: "production" },
      identity,
    ).then(
      (value) => ({ status: "fulfilled", value }),
      (error) => ({ status: "rejected", error }),
    );

    const deadline = Date.now() + 5000;
    let isWaitingForLock = false;
    while (Date.now() < deadline) {
      const [activity] = await admin.unsafe(
        "select wait_event_type from pg_catalog.pg_stat_activity where pid = $1",
        [pid],
      );
      if (activity?.wait_event_type === "Lock") {
        isWaitingForLock = true;
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(
      isWaitingForLock,
      true,
      "Replay must be waiting for the writer",
    );

    await writer.unsafe(
      "insert into public.users (id, clerk_user_id, email) values ($1, 'synthetic_concurrent', 'concurrent@example.invalid')",
      [userId],
    );
    await writer.unsafe("commit");

    const result = await replayResult;
    assert.equal(result.status, "rejected");
    assert.match(result.error.message, /divergent Postgres data/);
    const currentTables = await readSqlTables(writer);
    assert.equal(
      currentTables.users.length,
      plan.sourceTables.users.length + 1,
    );
    assert.equal(
      currentTables.transactions.length,
      plan.sourceTables.transactions.length,
    );
    await writer.unsafe("delete from public.users where id = $1", [userId]);
  } finally {
    await writer.unsafe("rollback");
    if (replayResult) await replayResult;
    await writer.end();
    await replayer.end();
  }
}

function prepareCliArtifacts(fixture, databaseUrl) {
  const root = path.resolve(process.cwd(), ".migration");
  const prefix = `rollback-cli-${process.pid}`;
  const directory = path.join(root, `${prefix}-input`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(root, 0o700);
  fs.chmodSync(directory, 0o700);
  const write = (name, contents) => {
    const destination = path.join(directory, name);
    fs.writeFileSync(destination, contents, { mode: 0o600, flag: "wx" });
    return destination;
  };
  const snapshot = write("source.json", JSON.stringify(fixture.sourceSnapshot));
  const target = write("target.json", JSON.stringify(fixture.targetSnapshot));
  const initialTarget = structuredClone(fixture.targetSnapshot);
  for (const table of [
    "users",
    "households",
    "householdMembers",
    "accounts",
    "instruments",
  ])
    initialTarget.tables[table] = initialTarget.tables[table].filter((row) =>
      row._id.endsWith("-old"),
    );
  for (const account of initialTarget.tables.accounts) {
    const mapping = initialTarget.mappings.find(
      (entry) =>
        entry.legacyTable === "accounts" && entry.targetId === account._id,
    );
    const source = fixture.sourceSnapshot.tables.accounts.find(
      (row) => row.id === mapping?.legacyId,
    );
    if (source) account.isArchived = source.is_archived;
  }
  for (const table of ["sourceFiles", "importRowChunks"])
    initialTarget.tables[table] = initialTarget.tables[table].filter(
      (row) => row.batchId === "batch-expired",
    );
  initialTarget.tables.importBatches =
    initialTarget.tables.importBatches.filter(
      (row) => row._id === "batch-expired",
    );
  initialTarget.tables.importBatches[0].status = "parsed";
  delete initialTarget.tables.importBatches[0].committedAt;
  delete initialTarget.tables.importBatches[0].committedVersionId;
  for (const table of [
    "holdingSnapshots",
    "sourceSnapshots",
    "transactions",
    "portfolioValuations",
    "portfolioVersions",
    "publicationReceipts",
  ])
    initialTarget.tables[table] = [];
  const targetBaseline = write(
    "target-baseline.json",
    JSON.stringify(initialTarget),
  );
  const configuration = write(
    "rollback-config.json",
    JSON.stringify({ sourceKind: "synthetic", backend: "Postgres" }),
  );
  const environment = write("rollback.env", `DATABASE_URL=${databaseUrl}\n`);
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();

  return {
    arguments: (mode, apply) => [
      "scripts/convex-migration/rollback.cjs",
      "--mode",
      mode,
      "--snapshot",
      snapshot,
      "--target-export",
      mode === "before-writes" ? targetBaseline : target,
      "--target-baseline",
      targetBaseline,
      "--env-file",
      environment,
      "--run-id",
      `${prefix}-${mode}`,
      "--apply",
      apply,
      "--rollback-commit",
      commit,
      "--rollback-config-file",
      configuration,
    ],
    receiptPath: (mode) =>
      path.join(root, `${prefix}-${mode}`, "rollback-receipt.json"),
  };
}

test(
  "real SQL exports preserve the old layout, require complete current declarations, and reject a partial migration",
  { skip: !databaseUrl },
  async () => {
    const name = testDatabaseName("migration");
    await withRollbackDatabase(name, async ({ sql, parsed }) => {
      const { extractSnapshot } = require("./export-snapshot.cjs");
      const extract = () =>
        extractSnapshot({
          environment: { DATABASE_URL: parsed.toString() },
          sourceKind: "synthetic",
          runId: `layout-${process.pid}`,
          evaluationTime: "2026-11-01T00:00:00Z",
          collectViews: async () => [],
          syntheticFiles: new Map(),
        });
      const migrationDirectory = path.resolve("packages/db/drizzle");
      for (const file of fs
        .readdirSync(migrationDirectory)
        .filter((name) => /^\d.*\.sql$/.test(name))
        .sort()) {
        if (file.startsWith("0013_")) {
          const historical = await extract();
          assert.equal(historical.schemaVersion, 1);
          assert.equal(historical.tableManifest.length, 12);
          assert.equal(
            Object.hasOwn(historical.tables, "source_snapshots"),
            false,
          );
        }
        await runDrizzleMigration(sql, path.join(migrationDirectory, file));
      }
      const current = await extract();
      assert.equal(current.schemaVersion, 2);
      assert.equal(current.tableManifest.length, 13);
      assert.deepEqual(current.tables.source_snapshots, []);
      await sql.unsafe("drop table source_snapshots");
      await assert.rejects(extract(), /migration is incomplete/);
    });
  },
);
