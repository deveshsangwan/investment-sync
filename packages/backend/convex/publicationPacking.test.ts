import { expect, it } from "vitest";
import { buildPortfolioPublication } from "@investment-sync/portfolio-domain";
import { parseRows, utf8Bytes, digest } from "./model/importLimits";
import { portfolioLimits } from "./model/portfolioLimits";
import { capacityRows } from "./testing/publicationCapacity";
import { projectionRecords } from "./model/publicationProjection";
import {
  publicationLimits,
  publicationPackets,
  publicationPayloadChunks,
  scopeRecordSchema,
} from "./model/publicationStages";

it("packs sparse high-cardinality scopes without exceeding the manifest or transaction reference limits", () => {
  const source = {
    group: "G",
    completeness: "complete",
    granularity: "instrument",
    priority: 0,
  };
  const identity = (position: number) => ({
    accountName: position < 1024 ? "A0" : "A1",
    provider: "FAKE",
    instrumentName: `I${position % 1024}`,
    symbol: `S${position % 1024}`,
    assetClass: "indian_stock",
    currency: "INR",
    sourceType: "investment_portfolio_xlsx",
    metadata: {},
    numericProvenance: {},
    source,
  });
  const rows = parseRows(
    JSON.stringify([
      ...Array.from({ length: 2048 }, (_, index) => ({
        ...identity(index),
        kind: "holding",
        sourceDate: "2025-01-01",
        quantity: "1",
        investedAmount: "1",
        currentValue: "1",
        pnlAmount: "0",
      })),
      ...Array.from({ length: 3952 }, (_, index) => ({
        ...identity(index % 2048),
        kind: "transaction",
        tradeDate: index < 2048 ? "2024-01-01" : "2024-01-02",
        type: "buy",
        amount: "1",
      })),
    ]),
  );
  const publication = buildPortfolioPublication({
    existingFacts: rows.map((row, index) => ({
      row,
      provenance: {
        batchId: `b${Math.floor(index / 512)}`,
        sequence: Math.floor(index / 512) + 1,
        rowNumber: (index % 512) + 1,
        parserVersion: "fake",
        fallbackDate: "2025-01-01",
      },
    })),
  });
  expect(publication.facts).toHaveLength(portfolioLimits.facts);
  const records = projectionRecords(publication.projection);
  expect(records.positions).toHaveLength(2048);
  expect(records.scopes).toHaveLength(6184);
  expect(records.scopes.length).toBeLessThanOrEqual(
    portfolioLimits.historyScopeRows,
  );
  const { packets, manifest } = publicationPackets(records);
  expect(manifest).toHaveLength(packets.length);
  expect(manifest.length).toBeLessThanOrEqual(publicationLimits.receipts);
  for (const packet of packets) {
    const rows: unknown = JSON.parse(packet.payloadJson);
    if (!Array.isArray(rows)) throw new Error("Expected a packet of rows");
    expect(rows.length).toBeLessThanOrEqual(publicationLimits.chunkRows);
    expect(utf8Bytes(packet.payloadJson)).toBeLessThanOrEqual(
      publicationLimits.chunkBytes,
    );
    if (packet.stage === "scopes") {
      const scopes = scopeRecordSchema.array().parse(rows);
      expect(
        scopes.reduce((total, scope) => total + scope.historyKeys.length, 0),
      ).toBeLessThanOrEqual(publicationLimits.scopeChunkReferences);
    }
  }
  expect(Math.ceil(records.scopes.length / 5)).toBeGreaterThan(
    publicationLimits.receipts,
  );
});

it("splits dense scope packets at 500 references even when row and byte budgets permit more", () => {
  const scopes = Array.from({ length: 12 }, (_, index) => ({
    key: `scope-${index}`,
    index: 0,
    historyKeys: Array.from({ length: 100 }, (_, key) => `fact-${key}`),
  }));
  const chunks = publicationPayloadChunks(
    scopes,
    scopes.map((scope) => scope.historyKeys.length),
  );
  expect(chunks.map((chunk) => chunk.count)).toEqual([5, 5, 2]);
});

it("packs ordered projection receipts for migration and appends immutable facts only for native uploads", () => {
  const publication = buildPortfolioPublication({
    existingFacts: [],
    batch: {
      id: "native",
      sequence: 1,
      parserVersion: "fixture",
      fallbackDate: "2025-01-01",
      rows: capacityRows(0).slice(0, 1),
    },
  });
  const records = projectionRecords(publication.projection);
  const migration = publicationPackets(records);
  const native = publicationPackets(records, publication.factsToPersist);
  const stages = [
    "history",
    "positions",
    "scopes",
    "summary",
    "assets",
    "timeline",
  ];
  expect(migration.packets.map(({ stage }) => stage)).toEqual(stages);
  expect(native.packets.map(({ stage }) => stage)).toEqual([
    ...stages,
    "facts",
  ]);
  expect(native.manifest.slice(0, -1)).toEqual(migration.manifest);
  const expected = { ...records, facts: publication.factsToPersist };
  for (const [i, packet] of native.packets.entries()) {
    const payload = JSON.stringify(expected[packet.stage]);
    expect(packet.payloadJson).toBe(payload);
    expect(native.manifest[i]).toEqual({
      stage: packet.stage,
      index: 0,
      count: expected[packet.stage].length,
      bytes: utf8Bytes(payload),
      digest: digest(payload),
    });
  }
});
