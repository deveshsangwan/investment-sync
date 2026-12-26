"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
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

interface Visit {
  pathname: string;
  origin: PageOrigin;
  parentOrigin?: PageOrigin;
  view: HoldingsView | null;
}

const HoldingsNavigationContext = createContext<HoldingsNavigation | null>(
  null,
);

function historyVisitKey() {
  const state: unknown = window.history.state;

  if (!state || typeof state !== "object" || !("portfolioVisit" in state))
    return null;

  return typeof state.portfolioVisit === "string" ? state.portfolioVisit : null;
}

export function HoldingsNavigationProvider({
  children,
}: {
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [visits] = useState(() => new Map<string, Visit>());
  const [visit, setVisit] = useState<Visit>({
    pathname,
    origin: holdingsOrigin,
    view: null,
  });

  // Keep financial search text in this household's memory. Only the opaque
  // lookup key belongs in the browser's history alongside Next's router state.
  useLayoutEffect(() => {
    const existing = historyVisitKey();

    if (existing && visits.get(existing)?.pathname === visit.pathname) {
      visits.set(existing, visit);
      return;
    }

    const key = crypto.randomUUID();
    visits.set(key, visit);
    window.history.replaceState(
      { ...window.history.state, portfolioVisit: key },
      "",
    );
  }, [visit, visits]);

  // Restore before the list initializes its filters. A new link may still
  // have the previous entry's state until Next commits the navigation.
  if (visit.pathname !== pathname) {
    const key = historyVisitKey();
    const previous = key ? visits.get(key) : undefined;
    const isParent = visit.origin.href === pathname;
    const isHoldingTrip =
      isHoldingPage(pathname) || pathname === "/holdings/manual";
    const origin = pageOriginFrom(visit.pathname, pathname);

    if (previous?.pathname === pathname) {
      setVisit(previous);
    } else {
      setVisit({
        pathname,
        origin:
          origin ??
          (isParent ? visit.parentOrigin : undefined) ??
          holdingsOrigin,
        parentOrigin: visit.origin,
        view: isParent || isHoldingTrip ? visit.view : null,
      });
    }
  }

  function saveView(view: HoldingsView) {
    setVisit((current) => ({ ...current, view }));
  }

  return (
    <HoldingsNavigationContext.Provider
      value={{
        savedView: visit.view,
        saveView,
        isReturningToHoldings: pathname === "/holdings" && visit.view !== null,
        pageOrigin: visit.origin,
      }}
    >
      {children}
    </HoldingsNavigationContext.Provider>
  );
}

function isHoldingPage(pathname: string) {
  return pathname.startsWith("/dashboard/holdings/");
}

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
