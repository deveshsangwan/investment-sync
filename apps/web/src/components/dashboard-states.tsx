"use client";

import { api } from "@investment-sync/backend/api";
import Link from "next/link";
import {
  Archive,
  ArrowRight,
  FileSpreadsheet,
  UploadCloud,
} from "lucide-react";
import { useCachedQuery } from "@/app/query-cache-provider";
import { EmptyState } from "@/components/portfolio-ui";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export function SetupRequired() {
  return (
    <Alert className="mb-4 border-amber-500/30 bg-amber-500/10">
      <AlertTitle>Portfolio data is not connected</AlertTitle>
      <AlertDescription>
        Ask a workspace administrator to finish the data connection, then try
        again.
      </AlertDescription>
    </Alert>
  );
}

export function EmptyPortfolio() {
  const current = useCachedQuery(api.users.current);
  const accounts = useCachedQuery(api.accounts.listAll);

  if (!current || !accounts) return null;

  if (accounts.length > 0) {
    const areAllArchived = accounts.every((account) => account.isArchived);

    return (
      <EmptyState
        className="mb-4"
        icon={areAllArchived ? Archive : FileSpreadsheet}
        title={
          areAllArchived ? "All accounts are archived" : "No current holdings"
        }
        description={
          areAllArchived
            ? "Holdings come back when the household owner unarchives an account."
            : "Nothing is held in your active accounts right now. Exited positions stay in Holdings."
        }
        action={
          <Button variant="secondary" asChild>
            <Link href={areAllArchived ? "/settings" : "/holdings"}>
              {areAllArchived ? "Open accounts" : "View holdings"}
            </Link>
          </Button>
        }
      />
    );
  }

  if (current.role === "viewer") {
    return (
      <EmptyState
        className="mb-4"
        icon={FileSpreadsheet}
        title="Nothing here yet"
        description="Holdings appear here once the household owner imports a statement."
      />
    );
  }

  return (
    <EmptyState
      className="mb-4"
      icon={UploadCloud}
      title="Import your first portfolio file"
      description="Upload a Tickertape, Vested or NPS statement, or your investment workbook. You can also add a ULIP by hand."
      action={
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" asChild>
            <Link href="/uploads">
              Import statement
              <ArrowRight className="size-4" />
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/holdings/manual">Add manually</Link>
          </Button>
        </div>
      }
    />
  );
}

export function MissingHolding() {
  return (
    <div className="mb-4">
      <EmptyState
        icon={FileSpreadsheet}
        title="This holding was not found"
        description="Its account may be archived, or a newer import may have replaced it."
        action={
          <Button variant="secondary" asChild>
            <Link href="/holdings">Back to holdings</Link>
          </Button>
        }
      />
    </div>
  );
}
