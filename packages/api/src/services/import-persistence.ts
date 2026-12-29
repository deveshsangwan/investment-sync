import { importBatches, type Database } from "@investment-sync/db";
import { and, eq } from "drizzle-orm";

// postgres.js rejects 65,534 parameters. Even our widest row binds fewer than 20.
const SQL_BATCH_SIZE = 2_000;

export function* importChunks<T>(rows: T[]) {
  for (let start = 0; start < rows.length; start += SQL_BATCH_SIZE) {
    yield rows.slice(start, start + SQL_BATCH_SIZE);
  }
}

export async function findCommittedDuplicate(
  db: Pick<Database, "select">,
  householdId: string,
  fileHash: string,
  parserVersion: string,
) {
  const [duplicate] = await db
    .select({ id: importBatches.id })
    .from(importBatches)
    .where(
      and(
        eq(importBatches.householdId, householdId),
        eq(importBatches.fileHash, fileHash),
        eq(importBatches.parserVersion, parserVersion),
        eq(importBatches.status, "committed"),
      ),
    )
    .limit(1);

  return duplicate;
}
