// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  HoldingsNavigationProvider,
  useHoldingsNavigation,
} from "./holdings-navigation";

const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));

const holding = "/dashboard/holdings/fake";

const view = {
  search: "fake",
  assetClass: "all",
  account: "all",
  currency: "all",
  status: "current",
  sort: "name",
  scrollY: 400,
} as const;

function Page() {
  const { pageOrigin, savedView, saveView, isReturningToHoldings } =
    useHoldingsNavigation();

  return (
    <>
      <a href={pageOrigin.href}>{pageOrigin.label}</a>
      <button onClick={() => saveView(view)}>Open holding</button>
      <output>
        {isReturningToHoldings ? savedView?.search : "default view"}
      </output>
    </>
  );
}

function openApp(pathname: string) {
  const app = () => (
    <HoldingsNavigationProvider>
      <Page />
    </HoldingsNavigationProvider>
  );
  route.pathname = pathname;
  window.history.replaceState(null, "", pathname);
  const rendered = render(app());

  function show(next: string) {
    route.pathname = next;
    rendered.rerender(app());
  }

  const entries: { pathname: string; state: unknown }[] = [];

  return {
    goTo(next: string) {
      entries.push({ pathname: route.pathname, state: window.history.state });
      window.history.pushState({}, "", next);
      show(next);
    },
    traverseTo(next: string) {
      const entry = entries.pop();
      expect(entry?.pathname).toBe(next);
      window.history.replaceState(entry?.state, "", next);
      show(next);
    },
  };
}

function backLink() {
  const link = screen.getByRole("link");

  return [link.textContent, link.getAttribute("href")];
}

function visit(...pathnames: string[]) {
  const app = openApp(pathnames[0] ?? "/");

  for (const pathname of pathnames.slice(1)) app.goTo(pathname);

  return backLink();
}

afterEach(cleanup);

it("forgets the previous visit when a new app opens on a direct link", () => {
  expect(visit("/dashboard", holding)).toEqual(["Overview", "/dashboard"]);
  cleanup();
  expect(visit(holding)).toEqual(["Holdings", "/holdings"]);
});

it("returns to the page that opened the holding", () => {
  expect(visit("/dashboard", holding)).toEqual(["Overview", "/dashboard"]);
  cleanup();
  expect(visit("/dashboard/asset-class/mutual_fund", holding)).toEqual([
    "Mutual funds",
    "/dashboard/asset-class/mutual_fund",
  ]);
  cleanup();
  expect(visit("/dashboard", "/holdings", holding)).toEqual([
    "Holdings",
    "/holdings",
  ]);
});

it("falls back to Holdings for a direct visit and survives a side trip", () => {
  expect(visit(holding)).toEqual(["Holdings", "/holdings"]);
  cleanup();
  expect(visit("/dashboard", holding, "/holdings/manual", holding)).toEqual([
    "Overview",
    "/dashboard",
  ]);
});

it("keeps the way back when the browser returns to a holding", () => {
  const app = openApp("/holdings");
  app.goTo(holding);
  app.goTo("/dashboard/asset-class/mutual_fund");
  app.traverseTo(holding);

  expect(backLink()).toEqual(["Holdings", "/holdings"]);
});

it("restores the holdings list after a detour from the holding", () => {
  const app = openApp("/holdings");
  act(() => screen.getByRole("button").click());
  app.goTo(holding);
  app.goTo("/dashboard/asset-class/mutual_fund");
  app.traverseTo(holding);
  app.traverseTo("/holdings");

  expect(screen.getByRole("status").textContent).toBe("fake");
});

it("starts a fresh list when the holding was not opened from it", () => {
  const app = openApp("/holdings");
  act(() => screen.getByRole("button").click());
  app.goTo("/dashboard");
  app.goTo(holding);
  app.goTo("/holdings");

  expect(screen.getByRole("status").textContent).toBe("default view");
});

it("returns from manual entry to the page that opened it", () => {
  expect(visit("/uploads", "/holdings/manual")).toEqual([
    "Imports",
    "/uploads",
  ]);
  cleanup();
  expect(visit("/dashboard", holding, "/holdings/manual")).toEqual([
    "Holding",
    holding,
  ]);
  cleanup();
  expect(visit("/holdings/manual")).toEqual(["Holdings", "/holdings"]);
});

it("restores each visit to the same holding with its own origin", () => {
  const app = openApp("/holdings");
  act(() => screen.getByRole("button").click());
  app.goTo(holding);
  app.goTo("/dashboard/asset-class/mutual_fund");
  app.goTo(holding);
  expect(backLink()).toEqual([
    "Mutual funds",
    "/dashboard/asset-class/mutual_fund",
  ]);
  app.traverseTo("/dashboard/asset-class/mutual_fund");
  app.traverseTo(holding);
  expect(backLink()).toEqual(["Holdings", "/holdings"]);
  app.traverseTo("/holdings");
  expect(screen.getByRole("status").textContent).toBe("fake");
});
