"use client";

import { api } from "@investment-sync/backend/api";
import { UploadCloud } from "lucide-react";
import Link from "next/link";
import { useConvexSession } from "@/app/convex-provider";
import { useCachedQuery } from "@/app/query-cache-provider";
import { Button } from "@/components/ui/button";

const noArgs = {};

/** Hidden from viewers, who cannot import into a shared household. */
export function ImportStatementButton({
  inHeader = false,
}: {
  inHeader?: boolean;
}) {
  const { status } = useConvexSession();
  const current = useCachedQuery(
    api.users.current,
    status === "ready" ? noArgs : "skip",
  );

  const accounts = useCachedQuery(
    api.accounts.listAll,
    inHeader && current?.role === "owner" ? noArgs : "skip",
  );

  if (current?.role !== "owner" || (inHeader && !accounts?.length)) return null;

  return (
    <Button asChild>
      <Link href="/uploads">
        <UploadCloud className="size-4" aria-hidden="true" />
        Import statement
      </Link>
    </Button>
  );
}
