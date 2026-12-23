import { formatDate } from "@/lib/format";

interface DatedHolding {
  snapshotDate: string;
  accountName: string;
}

/** Says when values are from, naming the stalest account when dates differ. */
export function describeSnapshotDates(holdings: readonly DatedHolding[]) {
  const dates = holdings.map((holding) => holding.snapshotDate).sort();
  const oldest = dates[0];
  const latest = dates.at(-1);

  if (!oldest || !latest) return "date unavailable";

  if (oldest === latest) return `as of ${formatDate(latest)}`;

  const oldestAccounts = new Set(
    holdings
      .filter((holding) => holding.snapshotDate === oldest)
      .map((holding) => holding.accountName),
  );
  const [firstAccount] = oldestAccounts;
  const source =
    oldestAccounts.size === 1
      ? firstAccount
      : `${oldestAccounts.size} accounts`;

  return `updated ${formatDate(latest)}, oldest values from ${formatDate(oldest)} (${source})`;
}
