"use client";

import { api } from "@investment-sync/backend/api";
import { UploadCloud } from "lucide-react";
import Link from "next/link";
import { useConvexSession } from "@/app/convex-provider";
import { useCachedQuery } from "@/app/query-cache-provider";
import { Button } from "@/components/ui/button";

const noArgs = {};

/** Hidden from viewers, who cannot import into a shared household. */
export function ImportStatementButton() {
  const { status } = useConvexSession();
  const current = useCachedQuery(
    api.users.current,
    status === "ready" ? noArgs : "skip",
  );

  if (current?.role === "viewer") return null;

  return (
    <Button asChild>
      <Link href="/uploads">
        <UploadCloud className="size-4" aria-hidden="true" />
        Import statement
      </Link>
    </Button>
  );
}
