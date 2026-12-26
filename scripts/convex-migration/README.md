# Phase 0 inventory commands

These commands collect aggregates. They do not migrate data.

Use explicit environment files made for production inventory. The scripts never load `.env.local`, `apps/web/.env.local`, or package-local files. Production inventory requires a remote Postgres URL with `sslmode=verify-full` and an HTTPS Storage URL. The Postgres command refuses local URLs and opens one repeatable-read, read-only transaction. Storage correlation requires separate database and Storage files so development Storage credentials cannot leak in through an environment cascade.

```text
pnpm migration:inventory:postgres -- --target production --env-file <operator-file> --run-id <run-id>
pnpm migration:inventory:storage -- --target production --database-env-file <database-operator-file> --storage-env-file <storage-operator-file> --run-id <run-id>
pnpm migration:capacity-note -- --run-id <run-id>
```

The first two commands write mode-0600 JSON under `.migration/<run-id>/`. Git ignores that directory. Console output contains no connection details, record identities, object paths, file hashes, or financial values.

The Storage inventory correlates every database-referenced path with the bucket listing. It downloads only referenced available objects, verifies the database hash and Storage byte metadata, and parses each file through the existing importer. The source schema has no database byte-size column, so the protected report records that comparison as unavailable.

The generated capacity note contains aggregate counts only. Once all production evidence matches, it records candidate ceilings with 50 percent headroom and the twice-largest synthetic fixture specification. Phase 3 remains the gate that measures Convex runtime limits.

The generator requires matching run IDs and database fingerprints, supported artifact schemas, a Storage fingerprint, and collection timestamps no more than 24 hours apart with Storage collected after Postgres. Every nonzero integrity, collision, or Storage finding blocks candidates unless `.migration/<run-id>/dispositions.json` records this constrained form:

```json
{
  "schemaVersion": 1,
  "runId": "<run-id>",
  "findings": [
    {
      "check": "<finding_key>",
      "disposition": "accepted_source_state",
      "reasonCode": "<sanitized_reason_code>"
    }
  ]
}
```

Finding keys and reason codes accept lowercase letters, digits, and underscores only. This prevents a disposition from carrying record identities or financial details into the committed note.

## Complete source snapshots and archive compatibility

Exports from the current SQL schema use snapshot schema version 2. Export and inventory detect the historical layout explicitly; a database with neither declaration storage nor the sequence column retains version 1, while a partially applied schema fails closed. The SQL archive includes `source_snapshots`, even when it is empty; target exports include `sourceSnapshots`. Version 1 archives keep their original twelve-table manifest and checksum. Readers verify the original envelope before adapting the absent declaration table to an empty array. They never infer historical completeness from holdings, transactions, expired files, or reparsing with a newer importer.

`source_snapshots` stores an immutable declaration for each committed batch row. It owns an account, household, source group, asset class, currency, effective date, complete scope, exact normalized payload, and the original parser version, fallback date, row number, and source sequence. It has no instrument or financial columns. Declarations remain durable when source files or import row chunks expire. Migration maps parent document IDs while preserving the original SQL batch ID in fact provenance; reverse replay maps that batch back to its SQL ID.

The nullable `import_batches.source_sequence` column records observation order for new SQL commits. The existing commit lock assigns a safe integer from the database clock and the retained high-water mark. Source dates still determine chronology; sequence only resolves observation order on equal report dates. Legacy holding creation order remains separate so chart arithmetic does not change after upserts. SQL migration `0013` must be included in any reviewed SQL recovery build before restoring a version 2 archive. Applying that schema or operating production remains an operator action outside this implementation.

The loader sends declarations after accounts, batches, and import rows, before financial facts. A declaration retains its original batch row key. Financial migration ordinals skip reserved declaration keys. Reverse replay includes declarations in receipt completeness, no-writes checks, schema checks, locks, table digests, and atomic replay. An arbitrary empty import still fails; a validated complete declaration is meaningful input.

Storage inventory compares persisted and newly parsed row counts only for the same parser version. Parser version differences are reported separately: adding an explicit declaration can legitimately add a row to a Vested report. This distinction does not excuse hash changes, same-version row-count mismatches, or parse failures.
