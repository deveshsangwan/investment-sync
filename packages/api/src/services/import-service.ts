import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import {
  accounts,
  holdingSnapshots,
  importBatches,
  importRows,
  instruments,
  portfolioValuations,
  sourceSnapshots,
  transactions,
  type Database,
} from "@investment-sync/db";
import {
  adaptLegacyRow,
  normalizedImportRowSchema,
  realizedSaleIdentity,
  type NormalizedHoldingRow,
  type NormalizedImportRow,
} from "@investment-sync/importers";
import { Clock, Effect } from "effect";
import { assertSourceWritesAllowed } from "../source-writes";
import {
  duplicateImportError,
  importWriteEffect,
  ImportConflictError,
  type ImportDependencies,
  ImportNotFoundError,
  ImportPersistenceError,
} from "./import-errors";
import { findCommittedDuplicate, importChunks } from "./import-persistence";
import type { MembershipContext } from "./membership";
import { clearHouseholdPortfolioCache } from "./portfolio-cache";
import {
  accountIdentityKey,
  instrumentIdentity,
  instrumentIdentityKey,
  type InstrumentIdentity,
} from "./portfolio/identity";

type ImportDatabase = Pick<
  Database,
  "execute" | "insert" | "select" | "update"
>;

export * from "./import-errors";
export {
  cleanupExpiredImportFiles,
  listImports,
  uploadAndProcessImport,
} from "./import-lifecycle";

export function commitImport(
  dependencies: ImportDependencies,
  membership: MembershipContext,
  importBatchId: string,
) {
  return Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      importWriteEffect(() =>
        commitImportPromise(
          dependencies,
          membership,
          importBatchId,
          new Date(now),
        ),
      ),
    ),
  );
}

async function commitImportPromise(
  ctx: ImportDependencies,
  membership: MembershipContext,
  importBatchId: string,
  committedAt: Date,
) {
  const committed = await ctx.db.transaction(async (tx) => {
    assertSourceWritesAllowed();

    const db: ImportDatabase = tx;
    // ponytail: the constant key serializes every import commit to prevent
    // identity races; scope by normalized identities when throughput requires it.
    await db.execute(
      sql`select pg_advisory_xact_lock(hashtext('investment-sync-import-commit'))`,
    );
    const [batch] = await db
      .select({
        status: importBatches.status,
        rowCount: importBatches.rowCount,
        fileHash: importBatches.fileHash,
        parserVersion: importBatches.parserVersion,
        uploadedAt: importBatches.uploadedAt,
      })
      .from(importBatches)
      .where(
        and(
          eq(importBatches.id, importBatchId),
          eq(importBatches.householdId, membership.householdId),
        ),
      )
      .limit(1)
      .for("update");
    if (!batch) {
      throw new ImportNotFoundError({ message: "Import Batch was not found" });
    }
    if (batch.status === "committed") return batch.rowCount;
    if (batch.status !== "parsed") {
      throw new ImportConflictError({
        message: "Import Batch is not ready to commit",
      });
    }
    if (batch.fileHash && batch.parserVersion) {
      const duplicate = await findCommittedDuplicate(
        db,
        membership.householdId,
        batch.fileHash,
        batch.parserVersion,
      );

      if (duplicate) throw duplicateImportError();
    }

    const batchRows = await db
      .select({
        id: importRows.id,
        rowNumber: importRows.rowNumber,
        payload: importRows.normalizedPayload,
      })
      .from(importRows)
      .innerJoin(importBatches, eq(importRows.importBatchId, importBatches.id))
      .where(
        and(
          eq(importRows.importBatchId, importBatchId),
          eq(importBatches.householdId, membership.householdId),
        ),
      )
      .orderBy(asc(importRows.rowNumber));

    if (batchRows.length === 0 || batchRows.length !== batch.rowCount) {
      throw new ImportPersistenceError({
        message: "Import Batch rows are incomplete",
      });
    }
    const parsedRows = batchRows.map((row, index) => {
      const parsed = normalizedImportRowSchema.safeParse(row.payload);
      if (!parsed.success) {
        throw new ImportPersistenceError({
          message: `Import Batch row ${index + 1} is invalid`,
          cause: parsed.error,
        });
      }
      return { id: row.id, rowNumber: row.rowNumber, payload: parsed.data };
    });
    const accountRows: AccountImportRow[] = [];
    for (const row of parsedRows) {
      if (
        row.payload.kind === "holding" ||
        row.payload.kind === "transaction" ||
        row.payload.kind === "source_snapshot"
      ) {
        accountRows.push(row.payload);
      }
    }

    assertSourceWritesAllowed();

    const accountIds = await ensureAccounts(
      db,
      membership.householdId,
      accountRows,
    );
    const instrumentIds = await ensureInstruments(
      db,
      accountRows.filter(
        (row): row is InstrumentImportRow => row.kind !== "source_snapshot",
      ),
    );
    // Use the database clock under the commit lock: application test clocks and
    // out-of-order report dates must not reorder same-day source evidence.
    const [sequence] = await db.execute(sql`
      select greatest(floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
        coalesce((select max(source_sequence) + 1 from import_batches), 0))::text as value
    `);
    const sourceSequence = Number(sequence?.value);
    if (!Number.isSafeInteger(sourceSequence) || sourceSequence < 0) {
      throw new ImportPersistenceError({ message: "Invalid source sequence" });
    }

    assertSourceWritesAllowed();

    await db
      .update(importBatches)
      .set({ sourceSequence })
      .where(eq(importBatches.id, importBatchId));
    const fallbackDate = batch.uploadedAt.toISOString().slice(0, 10);
    const declarationValues = parsedRows.flatMap(({ payload, rowNumber }) => {
      if (payload.kind !== "source_snapshot") return [];

      return [
        {
          householdId: membership.householdId,
          accountId: requiredMapValue(
            accountIds,
            accountKey(payload),
            "account",
          ),
          importBatchId,
          rowNumber,
          sourceType: payload.sourceType,
          snapshotDate: payload.sourceDate ?? fallbackDate,
          assetClass: payload.assetClass,
          currency: payload.currency,
          sourceGroup: payload.sourceGroup,
          completeness: payload.completeness,
          normalizedPayload: { ...adaptLegacyRow(payload) },
          sourceSequence,
          parserVersion: batch.parserVersion ?? "legacy-postgres",
          fallbackDate,
        },
      ];
    });
    for (const chunk of importChunks(declarationValues)) {
      assertSourceWritesAllowed();

      await db.insert(sourceSnapshots).values(chunk);
    }

    const holdingValues = parsedRows.flatMap(({ payload }) => {
      if (payload.kind !== "holding") return [];
      return [
        {
          householdId: membership.householdId,
          accountId: requiredMapValue(
            accountIds,
            accountKey(payload),
            "account",
          ),
          instrumentId: requiredMapValue(
            instrumentIds,
            instrumentKey(payload),
            "instrument",
          ),
          importBatchId,
          sourceType: payload.sourceType,
          snapshotDate: payload.sourceDate ?? fallbackDate,
          quantity: payload.quantity?.toString(),
          investedAmount: payload.investedAmount.toString(),
          currentValue: payload.currentValue.toString(),
          pnlAmount: payload.pnlAmount?.toString(),
          pnlPercent: payload.pnlPercent?.toString(),
          currency: payload.currency,
          sourcePayload: payload.metadata,
        },
      ];
    });

    await upsertImportRows(holdingValues, (chunk) => {
      return db
        .insert(holdingSnapshots)
        .values(chunk)
        .onConflictDoUpdate({
          target: [
            holdingSnapshots.householdId,
            holdingSnapshots.accountId,
            holdingSnapshots.instrumentId,
            holdingSnapshots.snapshotDate,
            holdingSnapshots.currency,
          ],
          set: {
            importBatchId,
            sourceType: sql`excluded.source_type`,
            quantity: sql`excluded.quantity`,
            investedAmount: sql`excluded.invested_amount`,
            currentValue: sql`excluded.current_value`,
            pnlAmount: sql`excluded.pnl_amount`,
            pnlPercent: sql`excluded.pnl_percent`,
            sourcePayload: sql`excluded.source_payload`,
          },
          // The portal statement contains richer NPS detail than the workbook.
          // All other same-day source pairs retain last-write-wins behavior.
          setWhere: sql`
            excluded.source_type = 'nps_csv'
              or ${holdingSnapshots.sourceType} <> 'nps_csv'
          `,
        })
        .returning({ id: holdingSnapshots.id });
    });

    const saleOccurrences = new Map<string, number>();
    const transactionValues = parsedRows.flatMap(({ payload }) => {
      if (payload.kind !== "transaction") return [];

      const saleIdentity = realizedSaleIdentity(payload);
      const occurrenceScope = JSON.stringify([
        accountKey(payload),
        instrumentKey(payload),
        saleIdentity,
      ]);
      const occurrence = (saleOccurrences.get(occurrenceScope) ?? 0) + 1;
      saleOccurrences.set(occurrenceScope, occurrence);

      return [
        {
          householdId: membership.householdId,
          accountId: requiredMapValue(
            accountIds,
            accountKey(payload),
            "account",
          ),
          instrumentId: requiredMapValue(
            instrumentIds,
            instrumentKey(payload),
            "instrument",
          ),
          importBatchId,
          type: payload.type,
          tradeDate: payload.tradeDate,
          quantity: payload.quantity?.toString(),
          price: payload.price?.toString(),
          amount: payload.amount.toString(),
          currency: payload.currency,
          metadata: saleIdentity
            ? {
                ...payload.metadata,
                realizedSaleIdentity: JSON.stringify([
                  saleIdentity,
                  occurrence,
                ]),
              }
            : payload.metadata,
        },
      ];
    });

    await upsertImportRows(transactionValues, (chunk) => {
      // Drizzle requires column targets for its upsert API; this index includes expressions.
      return db.execute<{ id: string }>(sql`
        ${db.insert(transactions).values(chunk).getSQL()}
        on conflict (household_id, account_id, instrument_id, trade_date, type,
          (case when metadata->'realizedSale' is not null then 0::numeric else amount end), currency,
          (coalesce(metadata->>'realizedSaleIdentity', '')))
        do update set
          import_batch_id = excluded.import_batch_id,
          amount = excluded.amount,
          quantity = excluded.quantity,
          price = excluded.price,
          metadata = excluded.metadata
        returning id
      `);
    });

    const valuationValues = parsedRows.flatMap(({ payload }) => {
      if (payload.kind !== "valuation") return [];
      return [
        {
          householdId: membership.householdId,
          valuationDate: payload.valuationDate,
          investedAmount: payload.investedAmount.toString(),
          currentValue: payload.currentValue.toString(),
          pnlAmount: (
            payload.pnlAmount ?? payload.currentValue - payload.investedAmount
          ).toString(),
          currency: payload.currency,
          metadata: payload.metadata,
        },
      ];
    });

    await upsertImportRows(valuationValues, (chunk) => {
      return db
        .insert(portfolioValuations)
        .values(chunk)
        .onConflictDoUpdate({
          target: [
            portfolioValuations.householdId,
            portfolioValuations.valuationDate,
          ],
          set: {
            investedAmount: sql`excluded.invested_amount`,
            currentValue: sql`excluded.current_value`,
            pnlAmount: sql`excluded.pnl_amount`,
            currency: sql`excluded.currency`,
            metadata: sql`excluded.metadata`,
          },
        })
        .returning({ id: portfolioValuations.id });
    });

    const committedRowIds = parsedRows.map((row) => row.id);
    assertSourceWritesAllowed();

    await db
      .update(importRows)
      .set({ isCommitted: true })
      .where(inArray(importRows.id, committedRowIds));

    assertSourceWritesAllowed();

    await db
      .update(importBatches)
      .set({ status: "committed", committedAt })
      .where(
        and(
          eq(importBatches.id, importBatchId),
          eq(importBatches.householdId, membership.householdId),
        ),
      );

    assertSourceWritesAllowed();

    return parsedRows.length;
  });

  clearHouseholdPortfolioCache(membership.householdId);

  return { committed };
}

async function upsertImportRows<T>(
  rows: T[],
  upsert: (chunk: T[]) => Promise<{ id: string }[]>,
) {
  const affectedIds = new Set<string>();

  for (const chunk of importChunks(rows)) {
    assertSourceWritesAllowed();

    // PostgreSQL rejects two updates of one target in a single upsert. Preserve
    // that rollback when the conflicting rows land in different statements.
    for (const { id } of await upsert(chunk)) {
      if (affectedIds.has(id)) {
        throw new ImportPersistenceError({
          message: "Import operation failed",
        });
      }

      affectedIds.add(id);
    }
  }
}

type InstrumentImportRow = NormalizedHoldingRow | NormalizedTransactionRow;
type AccountImportRow =
  | InstrumentImportRow
  | Extract<NormalizedImportRow, { kind: "source_snapshot" }>;
type NormalizedTransactionRow = Extract<
  NormalizedImportRow,
  { kind: "transaction" }
>;

async function ensureAccounts(
  db: ImportDatabase,
  householdId: string,
  rows: AccountImportRow[],
): Promise<Map<string, string>> {
  async function loadAccountIds() {
    const existing = await db
      .select({
        id: accounts.id,
        name: accounts.name,
        provider: accounts.provider,
      })
      .from(accounts)
      .where(eq(accounts.householdId, householdId))
      .orderBy(asc(accounts.createdAt), asc(accounts.id));

    return new Map(
      existing.map((account) => [accountIdentityKey(account), account.id]),
    );
  }

  const existingByKey = await loadAccountIds();
  const missing = uniqueByKey(
    rows.filter((row) => !existingByKey.has(accountKey(row))),
    accountKey,
  );

  for (const chunk of importChunks(missing)) {
    assertSourceWritesAllowed();

    await db
      .insert(accounts)
      .values(
        chunk.map((row) => ({
          householdId,
          name: row.accountName.trim(),
          provider: row.provider.trim(),
          accountType: row.assetClass,
          currency: row.currency,
        })),
      )
      .onConflictDoNothing();
  }

  return loadAccountIds();
}

async function ensureInstruments(
  db: ImportDatabase,
  rows: InstrumentImportRow[],
): Promise<Map<string, string>> {
  const identities = uniqueByKey(
    rows.map((row) =>
      instrumentIdentity({
        assetClass: row.assetClass,
        currency: row.currency,
        symbol: row.symbol ?? null,
        name: row.instrumentName,
      }),
    ),
    (identity) => identity.key,
  );
  if (identities.length === 0) return new Map();

  async function loadInstrumentIds() {
    const existing = await db
      .select({
        id: instruments.id,
        name: instruments.name,
        symbol: instruments.symbol,
        assetClass: instruments.assetClass,
        currency: instruments.currency,
      })
      .from(instruments)
      .where(instrumentIdentityWhere(identities))
      .orderBy(asc(instruments.createdAt), asc(instruments.id));

    return new Map(
      existing.map((instrument) => [
        instrumentIdentityKey(instrument),
        instrument.id,
      ]),
    );
  }

  const existingByKey = await loadInstrumentIds();
  const missing = uniqueByKey(
    rows.filter((row) => !existingByKey.has(instrumentKey(row))),
    instrumentKey,
  );

  for (const chunk of importChunks(missing)) {
    assertSourceWritesAllowed();

    await db
      .insert(instruments)
      .values(
        chunk.map((row) => ({
          name: row.instrumentName.trim(),
          symbol: cleanOptionalText(row.symbol),
          isin: "isin" in row ? cleanOptionalText(row.isin) : undefined,
          assetClass: row.assetClass,
          currency: row.currency,
        })),
      )
      .onConflictDoNothing();
  }

  return loadInstrumentIds();
}

function accountKey(row: AccountImportRow): string {
  return accountIdentityKey({
    provider: row.provider,
    name: row.accountName,
  });
}

function instrumentKey(row: InstrumentImportRow): string {
  return instrumentIdentityKey({
    assetClass: row.assetClass,
    currency: row.currency,
    symbol: row.symbol ?? null,
    name: row.instrumentName,
  });
}

function instrumentIdentityWhere(identities: InstrumentIdentity[]) {
  // One parameter per identity keeps a 25,000-row lookup within the driver limit.
  const groups = new Map<
    string,
    {
      assetClass: InstrumentIdentity["assetClass"];
      currency: InstrumentIdentity["currency"];
      symbols: string[];
      names: string[];
    }
  >();

  for (const { assetClass, currency, symbol, name } of identities) {
    const key = `${assetClass}|${currency}`;
    let group = groups.get(key);

    if (!group) {
      group = { assetClass, currency, symbols: [], names: [] };
      groups.set(key, group);
    }

    if (symbol) group.symbols.push(symbol);
    else group.names.push(name);
  }

  return or(
    ...Array.from(groups.values(), ({ assetClass, currency, symbols, names }) =>
      and(
        eq(instruments.assetClass, assetClass),
        eq(instruments.currency, currency),
        or(
          inArray(sql`upper(trim(${instruments.symbol}))`, symbols),
          and(
            sql`nullif(trim(${instruments.symbol}), '') is null`,
            inArray(sql`lower(trim(${instruments.name}))`, names),
          ),
        ),
      ),
    ),
  );
}

function cleanOptionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function uniqueByKey<T>(rows: T[], keyFor: (row: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = keyFor(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function requiredMapValue(
  values: Map<string, string>,
  key: string,
  label: string,
): string {
  const value = values.get(key);
  if (!value) {
    throw new ImportPersistenceError({
      message: `Failed to resolve ${label} for import row`,
    });
  }
  return value;
}
