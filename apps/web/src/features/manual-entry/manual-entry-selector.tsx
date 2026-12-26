"use client";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select-field";

export interface ManualEntrySelection {
  mode: "create" | "update";
  policyId: string | null;
}

export function ManualEntrySelector({
  selection,
  policies,
  isBusy,
  onChange,
}: {
  selection: ManualEntrySelection;
  policies: readonly { id: string; name: string; provider: string }[];
  isBusy: boolean;
  onChange: (selection: ManualEntrySelection) => void;
}) {
  return (
    <div className="mb-5 grid gap-4 border-b border-border/70 pb-5">
      <SegmentedControl
        legend="Entry type"
        value={selection.mode}
        disabled={isBusy}
        options={[
          { value: "create", label: "Add new" },
          {
            value: "update",
            label: "Update existing",
            disabled: policies.length === 0,
          },
        ]}
        onChange={(mode) =>
          onChange({
            mode,
            policyId:
              selection.policyId ??
              (policies.length === 1 ? (policies[0]?.id ?? null) : null),
          })
        }
      />
      {selection.mode === "update" ? (
        <SelectField
          label="Policy to update"
          value={
            policies.some((policy) => policy.id === selection.policyId)
              ? (selection.policyId ?? "")
              : ""
          }
          placeholder="Choose an existing policy"
          options={policies.map((policy) => [
            policy.id,
            `${policy.name} (${policy.provider})`,
          ])}
          onChange={(policyId) => onChange({ mode: "update", policyId })}
          disabled={isBusy}
        />
      ) : null}
    </div>
  );
}
