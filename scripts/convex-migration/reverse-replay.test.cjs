const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createRollbackFixture,
  CREATED_AT,
} = require("./rollback-fixtures.cjs");
const {
  buildReverseReplayPlan,
  deterministicUuid,
  verifyNoConvexWrites,
} = require("./reverse-replay.cjs");

for (const table of [
  "householdInvites",
  "householdAuditEvents",
  "manualPolicies",
  "historicalCurrencyRates",
]) {
  test(`rollback blocks a write confined to ${table}`, () => {
    const fixture = createRollbackFixture();
    const initial = structuredClone(fixture.targetSnapshot);
    delete fixture.targetSnapshot.tables[table];
    assert.throws(() => buildReverseReplayPlan(fixture), {
      code: "incomplete_target_export",
    });
    fixture.targetSnapshot.tables[table] = [];
    assert.equal(
      verifyNoConvexWrites(initial, fixture.targetSnapshot).unchanged,
      true,
    );

    fixture.targetSnapshot.tables[table].push({ _id: "generated-write" });

    assert.throws(() => verifyNoConvexWrites(initial, fixture.targetSnapshot), {
      code: "unsupported_convex_writes",
    });
    assert.throws(() => buildReverseReplayPlan(fixture), {
      code: "unsupported_convex_writes",
    });
  });
}

test("fileless manual policy batches block recovery even in otherwise empty policy inventories", () => {
  const fixture = createRollbackFixture();
  const { sourceFiles, importBatches } = fixture.targetSnapshot.tables;
  const batch = importBatches.at(-1);
  assert.equal(sourceFiles.pop().batchId, batch._id);
  assert.throws(() => buildReverseReplayPlan(fixture), {
    code: "invalid_source_file_ownership",
  });

  batch.manualPolicyId = "policy";
  batch.parserVersion = "manual-policy-v1";

  assert.throws(() => buildReverseReplayPlan(fixture), {
    code: "unsupported_manual_policy_batch",
  });
});

test("malformed normalized payloads fail validation before hashing", () => {
  const fixture = createRollbackFixture();
  fixture.targetSnapshot.tables.importRowChunks[0].rowsJson = null;
  assert.throws(() => buildReverseReplayPlan(fixture), {
    code: "invalid_normalized_chunk",
  });
});

test("a newly parsed batch restores uncommitted rows", () => {
  const fixture = createRollbackFixture();
  const { importBatches, holdingSnapshots } = fixture.targetSnapshot.tables;
  const batch = importBatches.at(-1);
  batch.status = "parsed";
  delete batch.committedAt;
  delete batch.committedVersionId;
  holdingSnapshots.pop();

  const { tables } = buildReverseReplayPlan(fixture);
  const row = tables.import_rows.find(
    (row) =>
      row.import_batch_id === deterministicUuid("import_batches", batch._id),
  );
  assert.equal(row.is_committed, false);
});

test("migration's millisecond projection retains the mapped SQL quote until it is refreshed", () => {
  const fixture = createRollbackFixture();
  const source = {
    id: deterministicUuid("currency_rates", "source"),
    base: "USD",
    quote: "INR",
    rate: "82.2500000000",
    provider: "frankfurter",
    fetched_at: CREATED_AT,
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  };
  const quote = {
    _id: "rate-old",
    _creationTime: Date.parse(CREATED_AT),
    base: "USD",
    quote: "INR",
    rate: "82.25",
    provider: "frankfurter",
    status: "stale",
    fetchedAt: new Date(CREATED_AT).toISOString(),
    refreshRevision: 1,
    quoteRevision: 1,
  };
  fixture.sourceSnapshot.tables.currency_rates.push(source);
  fixture.targetSnapshot.tables.currencyRates.push(quote);
  fixture.targetSnapshot.mappings.push({
    legacyTable: "currency_rates",
    legacyId: source.id,
    targetTable: "currencyRates",
    targetId: quote._id,
    sourceJson: JSON.stringify(source),
  });

  const replayRate = () =>
    buildReverseReplayPlan(fixture).tables.currency_rates[0];
  assert.equal(replayRate().fetched_at, CREATED_AT);
  assert.equal(replayRate().rate, "82.25");

  quote.refreshRevision = 2;
  quote.quoteRevision = 2;
  assert.equal(replayRate().fetched_at, quote.fetchedAt);
  quote.rate = "83.5";
  quote.fetchedAt = "2026-01-03T00:00:00.12Z";
  assert.equal(replayRate().rate, "83.5");
  assert.equal(replayRate().fetched_at, quote.fetchedAt);
});
