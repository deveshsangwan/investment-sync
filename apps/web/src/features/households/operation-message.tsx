import { CircleAlert, CircleCheck } from "lucide-react";
import { cn } from "../../lib/utils";
import type { OperationResult } from "./use-management-operation";

export function OperationMessage({
  result,
  className,
}: {
  result: OperationResult | null;
  className?: string;
}) {
  const isError = result?.status === "error";
  const Icon = isError ? CircleAlert : CircleCheck;

  return (
    <div role={isError ? "alert" : "status"}>
      {result ? (
        <p
          className={cn(
            "flex items-start gap-2 text-sm leading-5",
            isError && "text-negative",
            className,
          )}
        >
          <Icon
            className={cn(
              "mt-0.5 size-4 shrink-0",
              !isError && "text-positive",
            )}
            aria-hidden="true"
          />
          <span>{result.message}</span>
        </p>
      ) : null}
    </div>
  );
}
