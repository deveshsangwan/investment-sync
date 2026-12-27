// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  AllocationDonutChart,
  PortfolioTimelineChart,
} from "./portfolio-charts";

afterEach(cleanup);

it("links positive allocations by descending value with their amounts and weights", () => {
  render(
    <AllocationDonutChart
      data={[
        { assetClass: "nps", currentValue: 2500, weight: 25 },
        { assetClass: "cash", currentValue: 0, weight: 0 },
        { assetClass: "mutual_fund", currentValue: 7500, weight: 75 },
      ]}
    />,
  );

  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual([
    "/dashboard/asset-class/mutual_fund",
    "/dashboard/asset-class/nps",
  ]);
  const funds = screen.getByRole("link", { name: /Mutual funds/ });
  expect(within(funds).getByText("75%")).toBeTruthy();
  expect(within(funds).getByText("₹7,500")).toBeTruthy();
  expect(
    funds.querySelector<HTMLElement>("[aria-hidden] > div")?.style.width,
  ).toBe("75%");
});

it("labels the timeline with the series available for this holding", () => {
  const point = { snapshotDate: "2026-01-01", currentValue: 120 };
  const view = render(<PortfolioTimelineChart data={[point]} />);
  expect(screen.queryByText("Invested")).toBeNull();
  expect(screen.getByLabelText("Current value over time")).toBeTruthy();

  view.rerender(
    <PortfolioTimelineChart data={[{ ...point, investedAmount: 100 }]} />,
  );
  expect(screen.getByText("Invested")).toBeTruthy();
  expect(
    screen.getByLabelText("Current value and invested over time"),
  ).toBeTruthy();
});
