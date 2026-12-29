// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConvexQueryBoundary } from "./convex-query-boundary";
import { MissingHolding } from "./dashboard-states";
import { PageLoading } from "./page-loading";
import { PortfolioContentSkeleton } from "./portfolio-skeleton";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("provides a way back for a missing holding", () => {
  render(<MissingHolding />);
  expect(
    screen.getByRole("link", { name: "Back to holdings" }).getAttribute("href"),
  ).toBe("/holdings");
});

it("keeps an accessible alert and working retry inside a custom fallback", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let failed = true;
  function Query() {
    if (failed) throw new Error("Unavailable");

    return <p>Recovered</p>;
  }

  render(
    <ConvexQueryBoundary
      title="Load failed"
      description="Retry the query"
      renderFallback={(fallback) => <main>{fallback}</main>}
    >
      <Query />
    </ConvexQueryBoundary>,
  );
  expect(screen.getByRole("main").contains(screen.getByRole("alert"))).toBe(
    true,
  );
  failed = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByText("Recovered")).toBeTruthy();
});

it.each(["overview", "asset", "holding"] as const)(
  "renders the ordered %s summary while data loads",
  (variant) => {
    render(
      variant === "asset" ? (
        <PageLoading page="asset" />
      ) : (
        <PortfolioContentSkeleton variant={variant} />
      ),
    );
    const loading = screen.getByRole("status", {
      name: "Loading portfolio data",
    });
    expect(loading.getAttribute("aria-busy")).toBe("true");
    const labels = screen.getAllByText(
      /^(Invested|Gain or loss|Return|Share of portfolio|XIRR)$/,
    );
    expect(labels.map((label) => label.textContent)).toEqual(
      variant === "asset"
        ? ["Invested", "Gain or loss", "Return", "Share of portfolio", "XIRR"]
        : ["Invested", "Gain or loss", "Return", "XIRR"],
    );
  },
);
