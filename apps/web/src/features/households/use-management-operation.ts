import { useState } from "react";
import { ConvexError } from "convex/values";

export interface OperationResult {
  status: "success" | "error";
  message: string;
}

export function useManagementOperation() {
  const [isPending, setPending] = useState(false);
  const [result, setResult] = useState<OperationResult | null>(null);

  async function run(
    operation: () => Promise<unknown>,
    success: string,
    failure = "This change could not be saved. Refresh your household and try again.",
  ) {
    setPending(true);
    setResult(null);
    try {
      await operation();
      setResult({ status: "success", message: success });
    } catch (cause) {
      const data: unknown = cause instanceof ConvexError ? cause.data : null;
      const message =
        typeof data === "string"
          ? data
          : data &&
              typeof data === "object" &&
              "message" in data &&
              typeof data.message === "string"
            ? data.message
            : failure;
      setResult({ status: "error", message });
    } finally {
      setPending(false);
    }
  }

  return { isPending, result, run };
}

export const managementInputClass =
  "mt-1.5 h-11 w-full rounded-[8px] border border-input bg-background px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";
