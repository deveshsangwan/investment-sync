import {
  realizedSaleIdentity,
  parseStoredRealizedSaleIdentity,
} from "@investment-sync/importers/realized-sales";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import {
  accountKey,
  instrumentKey,
  sourceGroupKey,
  canonicalPositionKey,
  positionKey,
} from "./identity";
import { compareText } from "./ordering";
import { groupBy } from "./grouping";
import { canonicalDecimal, FinancialDecimal } from "./numeric";
import {
  eligibleSnapshots,
  nativeTotals,
  selectPositions,
  snapshotTimeline,
  holdingsTimeline,
  timelineWithManualPolicies,
} from "./sourceSnapshots";
import type {
  HoldingFact,
  SourceSnapshotFact,
  HoldingRow,
  IdentifiedFact,
  PortfolioFact,
  PortfolioPublication,
  PublicationInput,
  TransactionFact,
  ValuationRow,
  PositionProjection,
} from "./types";

export function buildPortfolioPublication(
  input: PublicationInput,
): PortfolioPublication {
  const incoming = incomingFacts(input.batch);
  const factsByKey = new Map<string, PortfolioFact>();
  const newFactKeys = new Set<string>();

  for (const [index, stored] of [
    ...input.existingFacts,
    ...incoming,
  ].entries()) {
    // Persistence may attach derived identity fields. Only immutable source
    // content participates in replay comparison and publication digests.
    const fact = { row: stored.row, provenance: stored.provenance };
    validateFact(fact);
    const key = JSON.stringify([
      fact.provenance.batchId,
      fact.provenance.rowNumber,
    ]);
    const existing = factsByKey.get(key);
    if (existing && stableJson(existing) !== stableJson(fact)) {
      throw new Error("Conflicting content for an immutable import row");
    }

    if (!existing) {
      factsByKey.set(key, fact);
      if (index >= input.existingFacts.length) newFactKeys.add(key);
    }
  }

  const facts = [...factsByKey.values()].sort(compareFacts);
  const {
    holdings,
    transactions,
    valuations,
    sourceSnapshots,
    identifiedFacts,
  } = resolveFacts(facts);
  const eligible = eligibleSnapshots(holdings);
  const selected = selectPositions(eligible, sourceSnapshots);
  const currentFacts = new Set(selected.current);
  const datedHoldings = [...holdings].sort(bySnapshotDate);
  const historyByPosition = groupBy(datedHoldings, (fact) => fact.positionKey);
  const historyByInstrument = groupBy(
    datedHoldings,
    (fact) => fact.instrumentKey,
  );
  const transactionsByInstrument = groupBy(
    transactions,
    (fact) => fact.instrumentKey,
  );
  const transactionsByAccountInstrument = groupBy(transactions, (fact) =>
    JSON.stringify([fact.accountKey, fact.instrumentKey]),
  );
  const projectPosition = (holding: HoldingFact): PositionProjection => ({
    positionKey: holding.positionKey,
    status: currentFacts.has(holding)
      ? ("current" as const)
      : ("exited" as const),
    holding,
    history: historyByPosition.get(holding.positionKey) ?? [],
    transactions:
      transactionsByAccountInstrument.get(
        JSON.stringify([holding.accountKey, holding.instrumentKey]),
      ) ?? [],
    instrumentHistory: historyByInstrument.get(holding.instrumentKey) ?? [],
    instrumentTransactions:
      transactionsByInstrument.get(holding.instrumentKey) ?? [],
  });
  const positions = [...selected.current, ...selected.exited].map(
    projectPosition,
  );
  const visiblePositionKeys = new Set(
    positions.map((position) => position.positionKey),
  );
  const latestByPosition = new Map(
    datedHoldings.map((holding) => [holding.positionKey, holding]),
  );
  const detailPositions = [...latestByPosition.values()]
    .filter((holding) => !visiblePositionKeys.has(holding.positionKey))
    .map(projectPosition);
  const totals = nativeTotals(selected.current.map((fact) => fact.row));
  const assetClasses = [
    ...new Set(
      [...eligible, ...sourceSnapshots].map((fact) => fact.row.assetClass),
    ),
  ]
    .sort()
    .map((assetClass) => ({
      assetClass,
      totals: nativeTotals(
        selected.current
          .filter((fact) => fact.row.assetClass === assetClass)
          .map((fact) => fact.row),
      ),
      timeline: timelineWithManualPolicies(
        eligible.filter((fact) => fact.row.assetClass === assetClass),
        snapshotTimeline(
          eligible.filter((fact) => fact.row.assetClass === assetClass),
          sourceSnapshots.filter((fact) => fact.row.assetClass === assetClass),
        ),
        false,
        new Set(),
        sourceSnapshots.filter((fact) => fact.row.assetClass === assetClass),
      ),
    }));
  const projection = {
    projectorVersion: "portfolio-v1" as const,
    asOfDate:
      [...selected.current, ...sourceSnapshots]
        .map((fact) => fact.snapshotDate)
        .sort()
        .at(-1) ?? null,
    sourceSnapshots,
    positions,
    detailPositions,
    totals,
    assetClasses,
    timeline: holdingsTimeline(
      eligible,
      sourceSnapshots,
      valuations.map((row) => row.valuationDate),
    ),
    hasExplicitValuations: valuations.length > 0,
    valuations,
    cashFlows: transactions.filter((fact) => !fact.row.metadata.realizedSale),
  };
  const reconciliation = {
    factCount: facts.length,
    holdingCount: holdings.length,
    transactionCount: transactions.length,
    valuationCount: valuations.length,
    ...(sourceSnapshots.length
      ? { sourceSnapshotCount: sourceSnapshots.length }
      : {}),
    currentCount: selected.current.length,
    exitedCount: selected.exited.length,
    nativeTotals: totals,
  };

  return {
    facts,
    factsToPersist: identifiedFacts.filter((fact) =>
      newFactKeys.has(
        JSON.stringify([fact.provenance.batchId, fact.provenance.rowNumber]),
      ),
    ),
    identifiedFacts,
    projection,
    reconciliation,
    digest: bytesToHex(
      // Derived histories repeat immutable facts. Hash the versioned inputs
      // and reconciliation once so digest work scales with source history.
      sha256(
        stableJson({
          format: "portfolio-input-v2",
          projectorVersion: projection.projectorVersion,
          facts,
          reconciliation,
        }),
      ),
    ),
  };
}

function incomingFacts(batch: PublicationInput["batch"]): PortfolioFact[] {
  if (!batch) return [];

  return batch.rows.map((row, index) => ({
    row,
    provenance: {
      batchId: batch.id,
      parserVersion: batch.parserVersion,
      sequence: batch.sequence,
      fallbackDate: batch.fallbackDate,
      rowNumber: index + 1,
    },
  }));
}

// Use the same ordering, source precedence and complete-report rules as publication.
// Reviewing current positions does not require computing timelines or returns.
export function previewHoldingChanges({
  existingFacts,
  batch,
}: PublicationInput) {
  const incoming = incomingFacts(batch);
  const touched = new Set(
    incoming.flatMap(({ row }) =>
      row.kind === "holding" ? [canonicalPositionKey(row)] : [],
    ),
  );

  function currentPositions(facts: PortfolioFact[]) {
    const { holdings, sourceSnapshots } = resolveFacts(
      facts.sort(compareFacts),
    );
    const { current } = selectPositions(
      eligibleSnapshots(holdings),
      sourceSnapshots,
    );

    return new Map(
      current.map((holding) => [holding.canonicalPositionKey, holding]),
    );
  }

  const before = currentPositions([...existingFacts]);
  const after = currentPositions([...existingFacts, ...incoming]);
  const changes = [];

  for (const [key, previous] of before) {
    if (!after.has(key))
      changes.push({ status: "exited" as const, holding: previous, previous });
  }

  for (const [key, holding] of after) {
    const previous = before.get(key);

    if (!previous) {
      changes.push({ status: "new" as const, holding, previous });
      continue;
    }

    const unchanged =
      previous.row.currentValue === holding.row.currentValue &&
      previous.row.investedAmount === holding.row.investedAmount &&
      previous.row.quantity === holding.row.quantity &&
      previous.row.pnlAmount === holding.row.pnlAmount &&
      previous.row.pnlPercent === holding.row.pnlPercent &&
      previous.accountKey === holding.accountKey;

    if (unchanged && !touched.has(key)) continue;

    changes.push({
      status: unchanged ? ("unchanged" as const) : ("updated" as const),
      holding,
      previous,
    });
  }

  return changes;
}

function resolveFacts(facts: PortfolioFact[]) {
  const holdings = new Map<string, HoldingFact>();
  const sourceSnapshots = new Map<string, SourceSnapshotFact>();
  const transactions = new Map<string, TransactionFact>();
  const valuations = new Map<string, ValuationRow>();
  const occurrences = new Map<string, number>();
  const identifiedFacts: IdentifiedFact[] = [];
  const accountNames = new Map<
    string,
    { accountName: string; provider: string }
  >();
  const instrumentNames = new Map<
    string,
    { instrumentName: string; symbol?: string; isin?: string }
  >();
  const policyNames = new Map<
    string,
    Pick<HoldingRow, "accountName" | "provider" | "instrumentName">
  >();

  for (const fact of facts) {
    const { provenance } = fact;
    if (fact.row.kind === "valuation") {
      const row = fact.row;
      identifiedFacts.push({
        ...fact,
        identity: { kind: "valuation", valuationKey: row.valuationDate },
      });
      valuations.set(row.valuationDate, {
        ...row,
        investedAmount: scaled(row.investedAmount, 4),
        currentValue: scaled(row.currentValue, 4),
        pnlAmount: scaled(
          row.pnlAmount ??
            new FinancialDecimal(row.currentValue)
              .minus(row.investedAmount)
              .toFixed(),
          4,
        ),
      });
      continue;
    }

    if (fact.row.kind === "source_snapshot") {
      const row = fact.row;
      const snapshotDate = row.sourceDate ?? provenance.fallbackDate;
      const group = sourceGroupKey(row);
      const key = JSON.stringify([group, snapshotDate]);
      identifiedFacts.push({
        ...fact,
        identity: {
          kind: "source_snapshot",
          accountKey: accountKey(row),
          sourceGroupKey: group,
          snapshotKey: key,
          snapshotDate,
        },
      });
      const previous = sourceSnapshots.get(key);
      if (!previous || previous.row.source.priority <= row.source.priority) {
        sourceSnapshots.set(key, {
          row,
          provenance,
          snapshotDate,
          accountKey: accountKey(row),
          sourceGroupKey: group,
          factKey: key,
        });
      }
      continue;
    }

    if (fact.row.policyId && fact.row.sourceType === "manual_snapshot") {
      policyNames.set(fact.row.policyId, {
        accountName: fact.row.accountName.trim(),
        provider: fact.row.provider.trim(),
        instrumentName: fact.row.instrumentName.trim(),
      });
    }

    const account = accountKey(fact.row);
    const instrument = instrumentKey(fact.row);
    if (!accountNames.has(account))
      accountNames.set(account, {
        accountName: fact.row.accountName.trim(),
        provider: fact.row.provider.trim(),
      });
    if (!instrumentNames.has(instrument))
      instrumentNames.set(instrument, {
        instrumentName: fact.row.instrumentName.trim(),
        symbol: fact.row.symbol?.trim() || undefined,
        ...("isin" in fact.row
          ? { isin: fact.row.isin?.trim() || undefined }
          : {}),
      });
    const row = {
      ...fact.row,
      ...accountNames.get(account),
      ...(fact.row.policyId ? {} : instrumentNames.get(instrument)),
    };

    if (row.kind === "holding") {
      const snapshotDate = row.sourceDate ?? provenance.fallbackDate;
      const key = JSON.stringify(
        row.policyId
          ? [positionKey(row), snapshotDate]
          : [account, instrument, snapshotDate],
      );
      identifiedFacts.push({
        ...fact,
        identity: {
          kind: "holding",
          accountKey: account,
          instrumentKey: instrument,
          positionKey: positionKey(row),
          sourceGroupKey: sourceGroupKey(row),
          canonicalPositionKey: canonicalPositionKey(row),
          snapshotKey: key,
          snapshotDate,
        },
      });
      const existing = holdings.get(key);
      if (existing && existing.row.source.priority > row.source.priority)
        continue;

      const normalized: HoldingRow = {
        ...row,
        quantity: optionalScaled(row.quantity, 10),
        investedAmount: scaled(row.investedAmount, 4),
        currentValue: scaled(row.currentValue, 4),
        pnlAmount: optionalScaled(row.pnlAmount, 4),
        pnlPercent:
          row.pnlPercent === undefined
            ? undefined
            : Number(scaled(String(row.pnlPercent), 6, 12)),
      };
      holdings.set(key, {
        row: normalized,
        provenance,
        snapshotDate,
        accountKey: account,
        instrumentKey: instrument,
        positionKey: positionKey(row),
        canonicalPositionKey: canonicalPositionKey(row),
        sourceGroupKey: sourceGroupKey(row),
        factKey: key,
        // SQL upserts retain a snapshot's original creation order even when
        // its winning financial values come from a later import.
        snapshotCreationOrder: existing?.snapshotCreationOrder ?? {
          sequence: provenance.sequence,
          rowNumber: provenance.rowNumber,
        },
      });
      continue;
    }

    const storedSale =
      row.metadata.realizedSale && row.metadata.realizedSaleIdentity
        ? parseStoredRealizedSaleIdentity(row.metadata.realizedSaleIdentity)
        : undefined;
    const fingerprint = JSON.stringify([
      account,
      instrument,
      row.sourceType,
      row.source.group,
      row.tradeDate,
      row.type,
      storedSale?.[0] ?? realizedSaleIdentity(row) ?? scaled(row.amount, 4),
      row.currency,
    ]);
    const batchFingerprint = JSON.stringify([provenance.batchId, fingerprint]);
    const nextOccurrence = (occurrences.get(batchFingerprint) ?? 0) + 1;
    occurrences.set(batchFingerprint, nextOccurrence);
    // SQL overlap upserts can leave separate occurrences attached to different batches.
    const occurrence = storedSale?.[1] ?? nextOccurrence;
    const occurrenceKey = JSON.stringify([fingerprint, occurrence]);
    identifiedFacts.push({
      ...fact,
      identity: {
        kind: "transaction",
        accountKey: account,
        instrumentKey: instrument,
        positionKey: positionKey(row),
        occurrenceKey,
      },
    });
    transactions.set(occurrenceKey, {
      row: {
        ...row,
        amount: row.metadata.realizedSale ? row.amount : scaled(row.amount, 4),
        quantity: row.metadata.realizedSale
          ? row.quantity
          : optionalScaled(row.quantity, 10),
        price: optionalScaled(row.price, 10),
      },
      provenance,
      accountKey: account,
      instrumentKey: instrument,
      positionKey: positionKey(row),
      occurrenceKey,
    });
  }

  return {
    identifiedFacts,
    sourceSnapshots: [...sourceSnapshots.values()],
    // Names follow the latest submitted correction, while financial values
    // follow snapshot dates. Immutable source facts retain their original names.
    holdings: [...holdings.values()].map((holding) => {
      const names = holding.row.policyId
        ? policyNames.get(holding.row.policyId)
        : undefined;

      return names
        ? { ...holding, row: { ...holding.row, ...names } }
        : holding;
    }),
    transactions: [...transactions.values()].sort(
      (a, b) =>
        compareText(a.row.tradeDate, b.row.tradeDate) ||
        compareText(a.occurrenceKey, b.occurrenceKey),
    ),
    valuations: [...valuations.values()].sort((a, b) =>
      compareText(a.valuationDate, b.valuationDate),
    ),
  };
}

function validateFact(fact: PortfolioFact) {
  const { row, provenance } = fact;
  if (
    !provenance.batchId ||
    !provenance.parserVersion ||
    !Number.isSafeInteger(provenance.sequence) ||
    provenance.sequence < 0 ||
    (provenance.sourceSequence !== undefined &&
      (!Number.isSafeInteger(provenance.sourceSequence) ||
        provenance.sourceSequence < 0)) ||
    !Number.isSafeInteger(provenance.rowNumber) ||
    provenance.rowNumber < 1
  ) {
    throw new Error("Invalid import provenance");
  }

  const date =
    row.kind === "holding" || row.kind === "source_snapshot"
      ? (row.sourceDate ?? provenance.fallbackDate)
      : row.kind === "valuation"
        ? row.valuationDate
        : row.tradeDate;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  ) {
    throw new Error("Invalid financial date");
  }

  if (
    row.kind !== "valuation" &&
    (!row.accountName.trim() ||
      !row.provider.trim() ||
      (row.kind !== "source_snapshot" && !row.instrumentName.trim()))
  )
    throw new Error("Empty portfolio identity");
  if (!Number.isFinite(row.source.priority))
    throw new Error("Invalid source priority");

  const values =
    row.kind === "source_snapshot"
      ? []
      : row.kind === "transaction"
        ? [row.amount, row.quantity, row.price]
        : [
            row.investedAmount,
            row.currentValue,
            row.pnlAmount,
            ...(row.kind === "holding" ? [row.quantity] : []),
          ];
  for (const value of values) {
    if (value !== undefined) canonicalDecimal(value);
  }
}

function scaled(value: string, scale: number, precision = 28): string {
  const rounded = new FinancialDecimal(value).toDecimalPlaces(
    scale,
    FinancialDecimal.ROUND_HALF_UP,
  );
  if (rounded.abs().gte(new FinancialDecimal(10).pow(precision - scale))) {
    throw new Error(
      `Financial value exceeds numeric(${precision},${scale}) capacity`,
    );
  }

  return rounded.toFixed();
}

function optionalScaled(
  value: string | undefined,
  scale: number,
): string | undefined {
  return value === undefined ? undefined : scaled(value, scale);
}

function compareFacts(left: PortfolioFact, right: PortfolioFact): number {
  return (
    (left.provenance.sourceSequence ?? left.provenance.sequence) -
      (right.provenance.sourceSequence ?? right.provenance.sequence) ||
    compareText(left.provenance.batchId, right.provenance.batchId) ||
    left.provenance.rowNumber - right.provenance.rowNumber
  );
}

function bySnapshotDate(left: HoldingFact, right: HoldingFact): number {
  return (
    compareText(left.snapshotDate, right.snapshotDate) ||
    compareFacts(left, right)
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((entry) => stableJson(entry ?? null)).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => compareText(a, b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(",")}}`;

  return JSON.stringify(value) ?? "null";
}
