import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { parseJson } from "./model/migrationValidators";
import { modules } from "./test.setup";
import {
  beginArguments,
  fixtures,
  runKey,
  migrate,
  evaluationTime,
  quote,
  uuid,
  first,
} from "../test/migrationFixtures";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllTimers();
  vi.useRealTimers();
});

const historicalRate = {
  date: "2025-04-01",
  rateDate: "2025-04-01",
  rate: "80",
  fetchedAt: evaluationTime,
  provider: "frankfurter-ecb",
} as const;

it("refuses migration into a database containing only historical rates", async () => {
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("MIGRATION_MODE", "synthetic");
  const t = convexTest(schema, modules);
  await t.run((ctx) =>
    ctx.db.insert("historicalCurrencyRates", historicalRate),
  );
  await expect(
    t.mutation(internal.migration.begin, beginArguments(fixtures())),
  ).rejects.toThrow("empty target");
});

it("applies archived-account visibility to all four migration reads", async () => {
  const t = await migrate();
  const owner = t.withIdentity({
    subject: "fake_other_owner",
    issuer: "https://fake.example",
    tokenIdentifier: "fake|other_owner",
  });
  const base = { runKey, legacyHouseholdId: uuid(12), quote };
  const assetClass = "indian_stock";
  const positionKey = uuid(72);
  const positions = await owner.query(api.portfolio.positions);
  expect(positions.current).toEqual([]);
  for (const [args, expected] of [
    [{ view: "positions" }, positions],
    [{ view: "overview" }, await owner.query(api.portfolio.overview)],
    [
      { view: "assetClassDetail", assetClass },
      await owner.query(api.portfolio.assetClassDetail, { assetClass }),
    ],
    [
      { view: "holdingDetail", positionKey },
      await owner.query(api.portfolio.holdingDetail, { positionKey }),
    ],
  ] as const) {
    const json = await t.query(internal.migrationViews.portfolioView, {
      ...base,
      ...args,
    });
    expect(JSON.parse(json)).toEqual(expected);
  }
});

it("uses the frozen spot rate only for SQL parity, and dated historical quotes for live views", async () => {
  const tables = fixtures();
  tables.portfolio_valuations = [];
  first(tables.instruments).currency = "USD";
  first(tables.instruments).asset_class = "us_stock";
  for (const row of [
    ...tables.accounts,
    ...tables.holding_snapshots,
    ...tables.transactions,
  ])
    row.currency = "USD";
  tables.holding_snapshots.push({
    ...first(tables.holding_snapshots),
    id: uuid(73),
    snapshot_date: historicalRate.date,
    invested_amount: "10",
    current_value: "20",
    import_batch_id: null,
  });
  const t = await migrate(tables);
  const base = {
    runKey,
    legacyHouseholdId: uuid(11),
    view: "overview",
    quote: {
      status: "fresh",
      provider: "frankfurter",
      rate: "85",
      fetchedAt: evaluationTime,
    },
  } as const;
  const read = async (policy?: "legacySpot") =>
    parseJson(
      await t.query(internal.migrationViews.portfolioView, {
        ...base,
        timelinePolicy: policy,
      }),
    );
  expect(await read()).toMatchObject({
    timeline: [],
    timelineMissingRateDates: [historicalRate.date, "2025-05-01"],
  });
  await t.run(async (ctx) => {
    await ctx.db.insert("historicalCurrencyRates", historicalRate);
    await ctx.db.insert("historicalCurrencyRates", {
      ...historicalRate,
      date: "2025-05-01",
    });
  });
  expect(await read()).toHaveProperty("timeline.0.currentValue", 1600);
  const legacy = await read("legacySpot");
  expect(legacy).toMatchObject({
    timeline: [
      {
        snapshotDate: historicalRate.date,
        currentValue: 1700,
        investedAmount: 850,
      },
      { snapshotDate: "2025-05-01", currentValue: 12750 },
    ],
    summary: { exchangeRates: [{ fetchedAt: evaluationTime }] },
  });
});

it("uses persisted valuation amounts in the SQL timeline even when holding observations differ", async () => {
  const tables = fixtures();
  Object.assign(first(tables.portfolio_valuations), {
    currency: "USD",
    valuation_date: historicalRate.date,
    current_value: "20",
    invested_amount: "10",
    pnl_amount: "10",
  });
  const t = await migrate(tables);
  const json = await t.query(internal.migrationViews.portfolioView, {
    runKey,
    legacyHouseholdId: uuid(11),
    view: "overview",
    timelinePolicy: "legacySpot",
    quote: {
      status: "fresh",
      provider: "frankfurter",
      rate: "85",
      fetchedAt: evaluationTime,
    },
  });
  expect(parseJson(json)).toMatchObject({
    timeline: [
      {
        snapshotDate: historicalRate.date,
        currentValue: 1700,
        investedAmount: 850,
      },
      { snapshotDate: "2025-05-01", currentValue: 150 },
    ],
  });
});
