import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { expect, it } from "vitest";
import seed from "../../../scripts/seed-fake-dev-data.cjs";

it.skipIf(!process.env.TEST_DATABASE_URL)(
  "refreshes only the owner's marked fixtures, preserving mixed and shared portfolios",
  async () => {
    const sql = postgres(process.env.TEST_DATABASE_URL);
    const owner = randomUUID();
    const peer = randomUUID();
    const rollback = new Error("discard fixtures");

    try {
      await expect(
        sql.begin(async (tx) => {
          await tx`insert into users (id, clerk_user_id) values (${owner}, ${owner}), (${peer}, ${peer})`;
          const [mine, theirs] = await tx`
        insert into households (name, owner_user_id)
        values ('Fake Dev Portfolio', ${owner}), ('Shared', ${peer}) returning id`;
          await tx`insert into household_members (household_id, user_id, role)
        values (${mine.id}, ${owner}, 'owner'), (${theirs.id}, ${owner}, 'viewer')`;
          const [fake, shared] = await tx`
        insert into accounts (household_id, name, provider, account_type, metadata)
        values (${mine.id}, 'Seed', 'Manual', 'other', '{"fakeSeed":true}'),
               (${theirs.id}, 'Shared', 'Manual', 'other', '{}') returning id`;
          const [instrument] =
            await tx`insert into instruments (symbol,name,asset_class,currency) values ('FAKENPS','Fake NPS Tier I','nps','INR') returning id`;
          await tx`insert into holding_snapshots
        (household_id,account_id,instrument_id,snapshot_date,invested_amount,current_value,source_payload)
        values (${mine.id},${fake.id},${instrument.id},'2025-01-01',1,2,'{"fakeSeed":true}'),
               (${mine.id},${fake.id},${instrument.id},'2025-02-01',2,3,'{}')`;

          const [imported] = await tx`insert into portfolio_valuations
            (household_id, valuation_date, invested_amount, current_value, pnl_amount)
            values (${mine.id}, '2025-01-31', 100, 125, 25) returning *`;
          const options = {
            clerkUserId: owner,
            email: "seed@example.test",
            reset: true,
          };
          let firstAccounts;
          let firstInstruments;
          for (let attempt = 0; attempt < 2; attempt++) {
            const result = await seed.seedPortfolio(tx, options);
            expect(result).toMatchObject({
              householdId: mine.id,
              valuationCount: 3,
            });
            expect(result.holdingSnapshotCount).toBe(12);

            const accounts = await tx`select id from accounts
              where household_id = ${mine.id} and id <> ${fake.id} order by id`;
            expect(accounts).toHaveLength(10);
            firstAccounts ??= accounts;
            expect(accounts).toEqual(firstAccounts);

            const snapshots =
              await tx`select instrument_id from holding_snapshots
              where household_id = ${mine.id} and source_payload @> '{"fakeSeed":true}'
              order by instrument_id`;
            expect(snapshots).toHaveLength(12);
            const instruments = [
              ...new Set(snapshots.map((row) => row.instrument_id)),
            ];
            expect(instruments).toHaveLength(5);
            expect(instruments).not.toContain(instrument.id);
            firstInstruments ??= instruments;
            expect(instruments).toEqual(firstInstruments);

            const valuations =
              await tx`select * from portfolio_valuations where household_id = ${mine.id} order by valuation_date`;
            expect(valuations).toHaveLength(4);
            expect(valuations[0]).toEqual(imported);
            expect(
              valuations.slice(1).map((row) => row.metadata.fakeSeed),
            ).toEqual([true, true, true]);
          }
          const [replacement] = await tx`update holding_snapshots
            set source_payload = '{"source":"import"}', current_value = 999
            where household_id = ${mine.id} and snapshot_date = '2026-05-31'
              and source_payload ->> 'source' = 'tickertape export'
              and instrument_id in (select id from instruments where symbol = 'FAKETCS')
            returning *`;
          expect(replacement).toBeDefined();

          for (let attempt = 0; attempt < 2; attempt++) {
            const result = await seed.seedPortfolio(tx, options);
            expect(result.holdingSnapshotCount).toBe(11);
            expect(
              await tx`select * from holding_snapshots where id = ${replacement.id}`,
            ).toEqual([replacement]);
            expect(
              await tx`select id from holding_snapshots where household_id = ${mine.id}
              and source_payload @> '{"fakeSeed":true}'`,
            ).toHaveLength(11);
          }

          expect(
            await tx`select id from accounts where id = ${shared.id}`,
          ).toHaveLength(1);
          expect(
            await tx`select role from household_members where user_id = ${owner} order by role`,
          ).toEqual([{ role: "owner" }, { role: "viewer" }]);
          expect(
            await tx`select current_value::int as value from holding_snapshots where household_id = ${mine.id} and account_id = ${fake.id}`,
          ).toEqual([{ value: 3 }]);
          await expect(
            seed.seedPortfolio(tx, { ...options, clerkUserId: peer }),
          ).rejects.toThrow(/Refusing to reset/);

          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      await sql.end();
    }
  },
);
