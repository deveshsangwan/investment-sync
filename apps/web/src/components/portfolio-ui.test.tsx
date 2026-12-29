// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { parseAssetClass } from "@/lib/asset-classes";
import {
  PageHeader,
  Panel,
  RailStat,
  SectionCard,
  StatRail,
  WeightBar,
} from "./portfolio-ui";

afterEach(cleanup);

it("keeps the signed result and its detail together on the summary rail", () => {
  render(
    <StatRail>
      <RailStat
        label="Return"
        value="−5%"
        tone="negative"
        detail="Since purchase"
      />
    </StatRail>,
  );
  const result = screen.getByText("−5%");
  expect(result.classList.contains("negative")).toBe(true);
  expect(result.parentElement?.textContent).toBe("Return−5%Since purchase");
});

it.each([
  [0, 2],
  [35, 35],
  [125, 100],
])("clamps the decorative bar for weight %s", (value, width) => {
  const { container } = render(<WeightBar value={value} />);
  expect(
    container.querySelector<HTMLElement>('[aria-hidden="true"] > span')?.style
      .width,
  ).toBe(`${width}%`);
});

it("preserves page and panel actions without introducing an amount toggle on settings", () => {
  render(
    <>
      <PageHeader
        title="Settings"
        hasAmounts={false}
        action={<a href="/uploads">Import</a>}
      />
      <Panel
        title="Accounts"
        action={<button>Rename</button>}
        bodyClassName="p-0"
      >
        Account list
      </Panel>
    </>,
  );
  expect(
    screen.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Import" }).getAttribute("href"),
  ).toBe("/uploads");
  expect(screen.getByRole("button").textContent).toBe("Rename");
  expect(screen.getByText("Account list").classList.contains("p-0")).toBe(true);
});

it("keeps the section heading, supporting text and content in the NPS card", () => {
  render(
    <SectionCard
      title="NPS"
      className="col-span-2"
      description="Scheme details"
    >
      Equity
    </SectionCard>,
  );
  expect(screen.getByRole("heading", { name: "NPS", level: 3 })).toBeTruthy();
  expect(
    screen
      .getByText("Scheme details")
      .closest(".col-span-2")
      ?.contains(screen.getByText("Equity")),
  ).toBe(true);
});

it("only accepts known asset classes for dashboard routes", () => {
  expect(parseAssetClass("mutual_fund")).toBe("mutual_fund");
  expect(parseAssetClass("unknown")).toBeUndefined();
});
