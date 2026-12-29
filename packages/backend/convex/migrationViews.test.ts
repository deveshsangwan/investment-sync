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
    pnl_amount: "7",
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
        pnlAmount: 595,
      },
      { snapshotDate: "2025-05-01", currentValue: 150 },
    ],
  });
});

it.each([true, false])(
  "keeps legacy valuations only when an archived account has no position history (unused = %s)",
  async (unused) => {
    const tables = fixtures();
    tables.accounts.push({
      ...first(tables.accounts),
      id: uuid(33),
      name: "Archived generated account",
      is_archived: true,
    });
    Object.assign(first(tables.portfolio_valuations), {
      valuation_date: "2025-04-01",
      current_value: "1100",
    });
    if (!unused)
      tables.holding_snapshots.push({
        ...first(tables.holding_snapshots),
        id: uuid(73),
        account_id: uuid(33),
        import_batch_id: null,
        current_value: "31000",
      });

    const t = await migrate(tables);
    const read = async (timelinePolicy?: "legacySpot") =>
      parseJson(
        await t.query(internal.migrationViews.portfolioView, {
          runKey,
          legacyHouseholdId: uuid(11),
          view: "overview",
          quote,
          timelinePolicy,
        }),
      );

    expect(await read("legacySpot")).toMatchObject({
      performance: { valuationCount: unused ? 1 : 0 },
      timeline: [
        ...(unused ? [{ snapshotDate: "2025-04-01", currentValue: 1100 }] : []),
        { snapshotDate: "2025-05-01", currentValue: 150 },
      ],
    });
    expect(await read()).toHaveProperty("performance.valuationCount", 0);
  },
);

it("counts only the observations on each pre-declaration date, then carries holdings into the current summary", async () => {
  const tables = fixtures();
  tables.portfolio_valuations = [];
  tables.accounts.push({
    ...first(tables.accounts),
    id: uuid(33),
    name: "Second account",
  });
  const holding = first(tables.holding_snapshots);
  tables.holding_snapshots.push(
    {
      ...holding,
      id: uuid(73),
      snapshot_date: "2025-03-01",
      invested_amount: "90",
      current_value: "100",
      import_batch_id: null,
    },
    {
      ...holding,
      id: uuid(74),
      snapshot_date: "2025-04-01",
      account_id: uuid(33),
      invested_amount: "50",
      current_value: "60",
      import_batch_id: null,
    },
  );
  const t = await migrate(tables);
  const read = async (timelinePolicy?: "legacySpot") =>
    parseJson(
      await t.query(internal.migrationViews.portfolioView, {
        runKey,
        legacyHouseholdId: uuid(11),
        view: "overview",
        quote,
        timelinePolicy,
      }),
    );

  expect(await read()).toHaveProperty("timeline.1.currentValue", 160);
  expect(await read("legacySpot")).toMatchObject({
    timeline: [
      { snapshotDate: "2025-03-01", currentValue: 100, investedAmount: 90 },
      { snapshotDate: "2025-04-01", currentValue: 60, investedAmount: 50 },
      {
        snapshotDate: "2025-05-01",
        currentValue: 210,
        investedAmount: 150,
        pnlAmount: 60,
      },
    ],
  });
});

it("counts only reported asset profit in the SQL view and keeps the live fallback", async () => {
  const t = await migrate();
  const read = async (timelinePolicy?: "legacySpot") =>
    parseJson(
      await t.query(internal.migrationViews.portfolioView, {
        runKey,
        legacyHouseholdId: uuid(11),
        view: "assetClassDetail",
        assetClass: "indian_stock",
        quote,
        timelinePolicy,
      }),
    );

  expect(await read()).toMatchObject({
    summary: { pnlAmount: 50, pnlPercent: 50 },
  });
  expect(await read("legacySpot")).toMatchObject({
    summary: { pnlAmount: 0, pnlPercent: 0 },
  });
});

it.each([
  {
    invested: "100",
    current: "101.14",
    profit: "1.14",
    legacy: { currentValue: 8318.77, pnlAmount: 93.76 },
    live: { currentValue: 8318.77, pnlAmount: 93.77 },
  },
  {
    invested: "1",
    current: "1.14",
    profit: "0.14",
    legacy: { currentValue: 93.76, pnlAmount: 11.52 },
    live: { currentValue: 93.77, pnlAmount: 11.52 },
  },
])(
  "uses SQL multiplication for the frozen USD holding worth $current",
  async ({ invested, current, profit, legacy, live }) => {
    const tables = fixtures();
    tables.portfolio_valuations = [];
    tables.transactions = [];
    for (const row of [
      ...tables.instruments,
      ...tables.accounts,
      ...tables.holding_snapshots,
    ])
      row.currency = "USD";
    Object.assign(first(tables.holding_snapshots), {
      invested_amount: invested,
      current_value: current,
      pnl_amount: profit,
    });
    const t = await migrate(tables);
    const read = async (
      view: "overview" | "assetClassDetail",
      timelinePolicy?: "legacySpot",
    ) =>
      parseJson(
        await t.query(internal.migrationViews.portfolioView, {
          runKey,
          legacyHouseholdId: uuid(11),
          view,
          assetClass: "indian_stock",
          timelinePolicy,
          quote: {
            status: "fresh",
            provider: "frankfurter",
            rate: "82.25",
            fetchedAt: evaluationTime,
          },
        }),
      );
    expect(await read("assetClassDetail", "legacySpot")).toMatchObject({
      summary: legacy,
    });
    expect(await read("assetClassDetail")).toMatchObject({ summary: live });
    expect(await read("overview", "legacySpot")).toMatchObject({
      summary: { currentValue: legacy.currentValue },
      timeline: [{ currentValue: legacy.currentValue }],
    });
    expect(await read("overview")).toHaveProperty(
      "summary.currentValue",
      live.currentValue,
    );
  },
);

async function usdAssetView(
  rows: { symbol: string; value: string; xirr?: number }[],
  rate: string,
) {
  const tables = fixtures();
  tables.portfolio_valuations = [];
  tables.transactions = [];
  for (const row of tables.accounts) row.currency = "USD";

  const instrument = first(tables.instruments);
  const holding = first(tables.holding_snapshots);
  tables.instruments = rows.map(({ symbol }, i) => ({
    ...instrument,
    id: uuid(40 + i),
    name: symbol,
    symbol,
    currency: "USD",
    isin: null,
  }));
  tables.holding_snapshots = rows.map(({ value, xirr }, i) => ({
    ...holding,
    id: uuid(71 + i),
    instrument_id: uuid(40 + i),
    import_batch_id: null,
    current_value: value,
    invested_amount: value,
    currency: "USD",
    source_payload: xirr === undefined ? {} : { xirr },
  }));

  const t = await migrate(tables);
  return async (timelinePolicy?: "legacySpot") =>
    parseJson(
      await t.query(internal.migrationViews.portfolioView, {
        runKey,
        legacyHouseholdId: uuid(11),
        view: "assetClassDetail",
        assetClass: "indian_stock",
        timelinePolicy,
        quote: {
          status: "fresh",
          provider: "frankfurter",
          rate,
          fetchedAt: evaluationTime,
        },
      }),
    );
}

it("converts each USD position before summing the SQL asset class", async () => {
  const read = await usdAssetView(
    [
      { symbol: "ALPHA", value: "283.93" },
      { symbol: "BETA", value: "600.82" },
    ],
    "87.9",
  );
  expect(await read("legacySpot")).toHaveProperty(
    "summary.currentValue",
    77769.53,
  );
  expect(await read()).toHaveProperty("summary.currentValue", 77769.52);
});

it("weights reported asset returns in SQL display order at the rounding boundary", async () => {
  const read = await usdAssetView(
    [
      { symbol: "ALPHA", value: "10.45", xirr: 10 },
      { symbol: "BETA", value: "150.58", xirr: 12 },
      { symbol: "GAMMA", value: "40.97", xirr: 15 },
    ],
    "82.25",
  );
  const summary = { xirr: 12.51, xirrDataQuality: "source_provided" };
  expect(await read("legacySpot")).toMatchObject({ summary });
  expect(await read()).toMatchObject({ summary });
});
