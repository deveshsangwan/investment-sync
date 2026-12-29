// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { DashboardClient } from "./dashboard-client";
import { HoldingDetailClient } from "./holdings/[id]/holding-detail-client";

const query = vi.fn<(name: string) => unknown>();
vi.mock("@/app/convex-provider", () => ({
  ConvexSessionGate: ({ children }: { children: ReactNode }) => children,
  useConvexSession: () => ({ status: "ready" }),
}));
vi.mock("@/app/query-cache-provider", () => ({
  useCachedQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    query(getFunctionName(ref)),
}));
vi.mock("@/components/portfolio-charts", () => ({
  AllocationDonutChart: () => null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/holdings/plan",
}));
vi.mock("@/components/holdings-navigation", () => ({
  useHoldingsNavigation: () => ({
    pageOrigin: { href: "/holdings", label: "Holdings" },
  }),
}));

const holding = {
  id: "plan",
  instrumentName: "Family plan",
  provider: "Insurer",
  accountId: "account",
  accountName: "Savings",
  currentValueInInr: 100,
  snapshotDate: "2026-07-01",
  assetClass: "ulip",
  currency: "INR",
  isCurrent: true,
};

afterEach(cleanup);

it.each([
  ["manual_snapshot", null, false, false],
  ["nps_csv", 3000, false, true],
  ["nps_csv", 3000, true, false],
] as const)(
  "shows expiry for %s with expiry %s and availability %s",
  (sourceType, expiresAt, fileAvailable, expired) => {
    query.mockImplementation((name) => {
      if (name === "portfolio:overview")
        return {
          holdings: [holding],
          performance: { cashFlowCount: 0, byAssetClass: [] },
          summary: {
            currentValue: 100,
            investedAmount: 90,
            pnlAmount: 10,
            exchangeRates: [],
            allocationByAssetClass: [],
          },
          timeline: [],
        };
      if (name === "imports:latestCommitted")
        return {
          sourceType,
          expiresAt,
          fileAvailable,
          fileName: "Latest record",
          committedAt: 1000,
        };
      if (name === "users:current") return { role: "owner" };
      if (name === "accounts:listAll") return [{ id: "account" }];
    });
    render(<DashboardClient />);

    expect(screen.getByRole("heading", { name: "Portfolio" })).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Import statement" })
        .getAttribute("href"),
    ).toBe("/uploads");
    expect(screen.getByText("Latest record")).toBeTruthy();
    expect(Boolean(screen.queryByText(/source file expired/))).toBe(expired);
  },
);

it("shows missing details for an unavailable holding and renders its values once available", () => {
  query.mockReturnValue(null);
  const { rerender } = render(<HoldingDetailClient />);
  expect(screen.getByText("This holding was not found")).toBeTruthy();

  query.mockImplementation((name) =>
    name === "portfolio:holdingDetail"
      ? { holding, history: [], sales: [], transactions: [] }
      : null,
  );
  rerender(<HoldingDetailClient />);
  expect(screen.getByRole("heading", { name: "Family plan" })).toBeTruthy();
  expect(screen.getByText("Dated snapshots")).toBeTruthy();
});
