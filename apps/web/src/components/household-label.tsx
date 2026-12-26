"use client";

import { createContext, useContext, useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { api } from "@investment-sync/backend/api";
import type { FunctionReturnType } from "convex/server";
import { Users, ChevronDown, Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMutation } from "convex/react";
import { useManagementOperation } from "@/features/households/use-management-operation";
import { OperationMessage } from "@/features/households/operation-message";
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

  return createPortal(<PortfolioSelector role={role} />, slot);
}

function PortfolioSelector({ role }: { role: "owner" | "viewer" }) {
  const households = useCachedQuery(api.households.list);
  const select = useMutation(api.households.select);
  const router = useRouter();
  const operation = useManagementOperation();
  const [isOpen, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    function closeOutside(event: Event) {
      if (
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      )
        setOpen(false);
    }

    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);

    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [isOpen]);

  if (!households || (role === "owner" && households.length < 2)) return null;

  return (
    <div
      ref={container}
      className="relative min-w-0"
      onKeyDown={(event) => {
        if (event.key === "Escape" && isOpen) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
        className="flex min-h-11 max-w-full items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <Users className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">
          {role === "viewer" ? "Shared portfolio" : "My portfolio"}
        </span>
        <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
      </button>
      {isOpen && (
        <div className="absolute -left-12 top-full max-h-[60dvh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border bg-card p-1.5 shadow-lg md:left-auto md:right-0">
          {households.map((household) => (
            <button
              type="button"
              key={household.id}
              disabled={household.isCurrent || operation.isPending}
              aria-current={household.isCurrent ? "true" : undefined}
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm enabled:hover:bg-muted aria-current:bg-muted"
              onClick={() =>
                void operation.run(async () => {
                  await select({ householdId: household.id });
                  router.replace("/dashboard");
                }, "Household changed.")
              }
            >
              <span className="min-w-0">
                {household.role === "owner"
                  ? "My portfolio"
                  : "Shared portfolio"}
                <span className="block wrap-anywhere text-xs text-muted-foreground">
                  {household.ownerEmail ?? household.name}
                </span>
              </span>
              {household.isCurrent && (
                <Check className="size-4 shrink-0" aria-hidden="true" />
              )}
            </button>
          ))}
          <OperationMessage result={operation.result} className="p-2" />
        </div>
      )}
    </div>
  );
}
