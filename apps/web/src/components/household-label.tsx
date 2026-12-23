"use client";

import { createContext, useContext } from "react";
import { createPortal } from "react-dom";
import { api } from "@investment-sync/backend/api";
import type { FunctionReturnType } from "convex/server";
import { Users } from "lucide-react";
import Link from "next/link";
import { useCachedQuery } from "@/app/query-cache-provider";

/** The app header sits outside the data provider, so it lends its element. */
const HouseholdSlotContext = createContext<HTMLElement | null>(null);
export const HouseholdSlotProvider = HouseholdSlotContext.Provider;

export function HouseholdLabel({
  role,
}: {
  role: FunctionReturnType<typeof api.users.current>["role"];
}) {
  const slot = useContext(HouseholdSlotContext);

  if (!slot) return null;

  return createPortal(
    role === "viewer" ? <SharedHousehold /> : <OwnHousehold />,
    slot,
  );
}

function SharedHousehold() {
  const members = useCachedQuery(api.households.members);

  if (!members) return null;

  // Households share a default name, so the owner's email identifies them.
  const owner = members.find((member) => member.role === "owner");

  return (
    <HouseholdLink label={`Shared by ${owner?.email ?? "another household"}`} />
  );
}

function OwnHousehold() {
  const households = useCachedQuery(api.households.list);

  if (!households || households.length < 2) return null;

  return <HouseholdLink label="Your portfolio" />;
}

function HouseholdLink({ label }: { label: string }) {
  return (
    <Link
      href="/settings"
      title={label}
      className="flex min-h-11 min-w-0 items-center gap-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <Users className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{label}</span>
      <span className="sr-only">. Change household in Accounts</span>
    </Link>
  );
}
