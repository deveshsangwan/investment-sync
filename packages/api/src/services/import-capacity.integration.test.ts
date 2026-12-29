import {
  holdingSnapshots,
  importBatches,
  importRows,
  instruments,
  portfolioValuations,
  transactions,
  type Database,
} from "@investment-sync/db";
import { and, count, eq, max, min } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  commitImport,
  runImportEffect,
  uploadAndProcessImport,
} from "./import-service";
import {
  contextFor,
  createHousehold,
  createFixture,
  holdingRow,
  transactionRow,
  valuationRow,
  fakeSupabase,
  requireTestDatabaseUrlInCi,
  resetDatabase,
  testDatabase,
  testDatabaseUrl,
  tickertapeCsv,
} from "./import-test-support";

requireTestDatabaseUrlInCi();

const describeDb = testDatabaseUrl ? describe : describe.skip;

describeDb("SQL import capacity", () => {
  const db = testDatabase() as Database;

  beforeEach(async () => {
    await resetDatabase(db);
  });

  it("uploads and commits 25,000 distinct holdings without exceeding the SQL parameter limit", async () => {
    const membership = await createHousehold(db);
    const ctx = contextFor(
      db,
      { clerkUserId: membership.userId },
      fakeSupabase().client,
    );
    const { importBatchId, rowCount } = await runImportEffect(
      uploadAndProcessImport(ctx, membership, {
        fileName: "holdings.csv",
        content: Buffer.from(tickertapeCsv(25_000)),
      }),
    );

    expect(rowCount).toBe(25_000);
    await expect(
      runImportEffect(commitImport(ctx, membership, importBatchId)),
    ).resolves.toEqual({ committed: 25_000 });

    expect(
      await db
        .select({
          committed: count(),
          first: min(importRows.rowNumber),
          last: max(importRows.rowNumber),
        })
        .from(importRows)
        .where(
          and(
            eq(importRows.importBatchId, importBatchId),
            eq(importRows.isCommitted, true),
          ),
        ),
    ).toEqual([{ committed: 25_000, first: 1, last: 25_000 }]);
    expect(
      await db
        .select({ holdings: count() })
        .from(holdingSnapshots)
        .where(eq(holdingSnapshots.importBatchId, importBatchId)),
    ).toEqual([{ holdings: 25_000 }]);
  }, 90_000);

  it("commits large transaction and valuation sets in one batch", async () => {
    const trades = Array.from({ length: 7_000 }, (_, index) =>
      transactionRow({ amount: index + 1 }),
    );
    const valuations = Array.from({ length: 10_000 }, (_, index) =>
      valuationRow({
        valuationDate: new Date(Date.UTC(1990, 0, index + 1))
          .toISOString()
          .slice(0, 10),
      }),
    );
    const fixture = await createFixture(db, [...trades, ...valuations]);
    const ctx = contextFor(db, fixture);

    await expect(
      runImportEffect(commitImport(ctx, fixture.membership, fixture.batchId)),
    ).resolves.toEqual({ committed: 17_000 });
    expect(await db.select({ trades: count() }).from(transactions)).toEqual([
      { trades: 7_000 },
    ]);
    expect(
      await db.select({ valuations: count() }).from(portfolioValuations),
    ).toEqual([{ valuations: 10_000 }]);
  }, 60_000);

  it("rolls back earlier writes when a later chunk updates the same holding twice", async () => {
    const rows = Array.from({ length: 2_000 }, (_, index) =>
      holdingRow({ symbol: `ABC${index}` }),
    );
    rows.push(holdingRow({ symbol: "ABC0", currentValue: 200 }));
    const fixture = await createFixture(db, rows);
    const ctx = contextFor(db, fixture);

    await expect(
      runImportEffect(commitImport(ctx, fixture.membership, fixture.batchId)),
    ).rejects.toMatchObject({ _tag: "ImportPersistenceError" });

    expect(
      await db.select({ status: importBatches.status }).from(importBatches),
    ).toEqual([{ status: "parsed" }]);
    expect(await db.select().from(holdingSnapshots)).toEqual([]);
    expect(await db.select().from(instruments)).toEqual([]);
    expect(
      await db
        .select()
        .from(importRows)
        .where(eq(importRows.isCommitted, true)),
    ).toEqual([]);
  }, 30_000);
});
