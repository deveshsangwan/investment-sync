"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { assetClassLabel } from "@/lib/asset-class-meta";

const assetClassRoutePrefix = "/dashboard/asset-class/";

export type PositionStatus = "current" | "exited" | "all";
export type SortKey = "value" | "pnl" | "return" | "name";

export interface HoldingsView {
  search: string;
  assetClass: string;
  account: string;
  currency: string;
  status: PositionStatus;
  sort: SortKey;
  scrollY: number;
}

export interface PageOrigin {
  href: string;
  label: string;
}

const holdingsOrigin: PageOrigin = { href: "/holdings", label: "Holdings" };

interface HoldingsNavigation {
  savedView: HoldingsView | null;
  saveView: (view: HoldingsView) => void;
  isReturningToHoldings: boolean;
  /** The page the back link on a holding or on manual entry returns to. */
  pageOrigin: PageOrigin;
}

const HoldingsNavigationContext = createContext<HoldingsNavigation | null>(
  null,
);

export function HoldingsNavigationProvider({
  children,
}: {
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [savedView, saveView] = useState<HoldingsView | null>(null);
  const [route, setRoute] = useState<{
    current: string;
    previous: string | null;
    origins: Record<string, PageOrigin>;
  }>({
    current: pathname,
    previous: null,
    origins: {},
  });

  // Returning list components need the origin before initializing their filters.
  if (route.current !== pathname) {
    // Next updates the address after rendering a link's page, while browser Back
    // and Forward change it first. Those return to a page that has its origin.
    const isTraversal = window.location.pathname === pathname;
    const origin = isTraversal ? null : pageOriginFrom(route.current, pathname);

    setRoute({
      current: pathname,
      previous: route.current,
      origins: origin
        ? { ...route.origins, [pathname]: origin }
        : route.origins,
    });
  }

  const originOf = (page: string) => route.origins[page] ?? holdingsOrigin;

  return (
    <HoldingsNavigationContext.Provider
      value={{
        savedView,
        saveView,
        isReturningToHoldings:
          pathname === "/holdings" &&
          route.previous !== null &&
          isHoldingPage(route.previous) &&
          originOf(route.previous).href === "/holdings",
        pageOrigin: originOf(pathname),
      }}
    >
      {children}
    </HoldingsNavigationContext.Provider>
  );
}

function isHoldingPage(pathname: string) {
  return pathname.startsWith("/dashboard/holdings/");
}

/** Side trips return null, so the page keeps the origin it already has. */
function pageOriginFrom(source: string, destination: string) {
  if (source === "/holdings") return holdingsOrigin;

  if (source === "/dashboard") return { href: source, label: "Overview" };

  if (source.startsWith(assetClassRoutePrefix)) {
    const assetClass = source.slice(assetClassRoutePrefix.length);

    return { href: source, label: assetClassLabel(assetClass) };
  }

  if (destination !== "/holdings/manual") return null;

  if (source === "/uploads") return { href: source, label: "Imports" };

  return isHoldingPage(source) ? { href: source, label: "Holding" } : null;
}

export function useHoldingsNavigation() {
  const navigation = useContext(HoldingsNavigationContext);

  if (!navigation) throw new Error("Holdings navigation provider is missing");

  return navigation;
}
