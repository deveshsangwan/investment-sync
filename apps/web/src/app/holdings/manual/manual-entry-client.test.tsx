// @vitest-environment jsdom
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { ManualEntryClient } from "./manual-entry-client";

const mocks = vi.hoisted(() => ({
  query: vi.fn<(name: string) => unknown>(),
  create: vi.fn(),
  commit: vi.fn(),
  updateValue: vi.fn(() =>
    Promise.resolve({
      policyId: "imported-position",
      batchId: "new-batch",
    }),
  ),
}));
vi.mock("@/components/holdings-navigation", () => ({
  useHoldingsNavigation: () => ({
    pageOrigin: { href: "/holdings", label: "Holdings" },
  }),
}));
vi.mock("convex/react", () => ({
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip" ? undefined : mocks.query(getFunctionName(query)),
  useMutation: (mutation: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(mutation);

    if (name === "manualPolicies:updateValue") return mocks.updateValue;
    if (name === "manualPolicies:create") return mocks.create;
    if (name === "imports:commit") return mocks.commit;

    throw new Error(`Unexpected mutation ${name}`);
  },
}));
vi.mock("@/app/convex-provider", () => ({
  ConvexSessionGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/convex-query-boundary", () => ({
  ConvexQueryBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/portfolio-ui", () => ({
  PageShell: ({ children }: { children: ReactNode }) => children,
  PageHeader: () => null,
  Panel: ({ children }: { children: ReactNode }) => children,
  EmptyState: () => null,
}));
vi.mock("@/components/amounts", () => ({
  Money: () => null,
  useAmountFormatters: () => ({
    formatSignedCurrency: (value: number) => String(value),
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each(["committed", "failed", "parsed"])(
  "loads saved imported values and submits their locked labels when the source batch is %s",
  async (status) => {
    mocks.query.mockImplementation((name) => {
      if (name === "users:current") return { role: "owner" };

      if (name === "manualPolicies:list")
        return [
          {
            id: "imported-position",
            provider: "Manual Workbook",
            name: "Bajaj Allianz Goal Assure",
            canEditNames: false,
            values: {
              investedAmount: "160000",
              currentValue: "183751",
              sourceDate: "2026-05-15",
            },
            draftValues: null,
            entry: {
              id: "source-batch",
              status,
              errorMessage: status === "committed" ? null : "Old import failed",
            },
          },
        ];

      return null;
    });

    render(<ManualEntryClient initialPolicyId="imported-position" />);

    expect(screen.queryByText("Value needs saving")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryAllByText("Not set")).toHaveLength(0);
    expect(
      screen
        .getByRole("textbox", { name: "Amount paid" })
        .getAttribute("value"),
    ).toBe("160000");
    const currentValue = screen.getByRole("textbox", { name: "Current value" });
    await userEvent.clear(currentValue);
    await userEvent.type(currentValue, "211077");
    await userEvent.click(screen.getByRole("button", { name: "Save update" }));

    await waitFor(() =>
      expect(mocks.updateValue).toHaveBeenCalledWith(
        expect.objectContaining({
          policyId: "imported-position",
          expectedBatchId: "source-batch",
          provider: "Manual Workbook",
          name: "Bajaj Allianz Goal Assure",
          currentValue: "211077",
        }),
      ),
    );
  },
);

function loadDraft(role = "owner", errorMessage: string | null = null) {
  mocks.query.mockImplementation((name) => {
    if (name === "users:current") return { role };

    if (name === "manualPolicies:list")
      return [
        {
          id: "manual-policy",
          provider: "Bajaj Life",
          name: "Goal Assure",
          canEditNames: true,
          values: {
            investedAmount: "160000",
            currentValue: "183751",
            sourceDate: "2026-05-15",
          },
          draftValues: {
            investedAmount: "180000",
            currentValue: "211077",
            sourceDate: "2026-05-16",
          },
          entry: { id: "draft-batch", status: "parsed", errorMessage },
        },
      ];

    return null;
  });
}

it("retains unsaved manual values and their original value date", async () => {
  loadDraft();
  render(<ManualEntryClient initialPolicyId="manual-policy" />);

  expect(screen.getByText("Value needs saving")).toBeTruthy();
  expect(
    screen.getByRole("textbox", { name: "Amount paid" }).getAttribute("value"),
  ).toBe("180000");
  expect(
    screen
      .getByRole("textbox", { name: "Current value" })
      .getAttribute("value"),
  ).toBe("211077");
  expect(screen.getByDisplayValue("2026-05-16")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Save update" }));
  await waitFor(() =>
    expect(mocks.updateValue).toHaveBeenCalledWith(
      expect.objectContaining({
        policyId: "manual-policy",
        expectedBatchId: "draft-batch",
        sourceDate: "2026-05-16",
        currentValue: "211077",
      }),
    ),
  );
});

it("only lets the current owner retry the selected failed draft", async () => {
  loadDraft("owner", "Save failed");
  const page = <ManualEntryClient initialPolicyId="manual-policy" />;
  const { rerender } = render(page);
  await userEvent.click(
    screen.getByRole("button", { name: "Try saving again" }),
  );

  expect(mocks.commit).toHaveBeenCalledWith({ batchId: "draft-batch" });

  loadDraft("viewer", "Save failed");
  rerender(<ManualEntryClient initialPolicyId="manual-policy" />);

  expect(screen.getByText(/Only the household owner/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try saving again" })).toBeNull();
});

it("defaults to the Indian date and rechecks it at submit across midnight", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-01T15:30:00Z"));
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-540);
  mocks.query.mockImplementation((name) => {
    if (name === "users:current") return { role: "owner" };
    if (name === "manualPolicies:list") return [];
    return null;
  });
  render(<ManualEntryClient />);

  const date = screen.getByLabelText("Value as of");
  expect(date.getAttribute("value")).toBe("2026-11-01");
  expect(date.getAttribute("max")).toBe("2026-11-01");
  for (const [label, value] of [
    ["Insurer", "Insurer"],
    ["Investment name", "Plan"],
    ["Amount paid", "100"],
    ["Current value", "120"],
    ["Value as of", "2026-11-02"],
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  const save = screen.getByRole("button", { name: "Add policy" });
  fireEvent.click(save);
  expect(screen.getByRole("alert").textContent).toContain("Choose today");
  expect(mocks.create).not.toHaveBeenCalled();

  vi.setSystemTime(new Date("2026-11-01T18:30:00Z"));
  fireEvent.click(save);
  expect(mocks.create).toHaveBeenCalledWith(
    expect.objectContaining({ sourceDate: "2026-11-02" }),
  );
});

it("stops offering a failed update when a newer workbook supplies the policy value", async () => {
  const draft = {
    id: "new-batch",
    status: "parsed",
    errorMessage: "Save failed",
  };
  const policy = {
    id: "imported-position",
    name: "Plan",
    provider: "Insurer",
    canEditNames: false,
    values: {
      investedAmount: "100",
      currentValue: "120",
      sourceDate: "2026-05-15",
    },
  };
  let replaced = false;

  mocks.query.mockImplementation((name) => {
    if (name === "users:current") return { role: "owner" };
    if (name === "imports:get") return draft;
    if (name === "manualPolicies:list")
      return [
        {
          ...policy,
          draftValues: replaced
            ? null
            : { ...policy.values, currentValue: "125" },
          entry: replaced
            ? { id: "workbook", status: "committed", errorMessage: null }
            : draft,
        },
      ];
  });

  const { rerender } = render(
    <ManualEntryClient initialPolicyId="imported-position" />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Save update" }));
  expect(mocks.updateValue).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Try saving again" })).toBeTruthy();

  replaced = true;
  rerender(<ManualEntryClient initialPolicyId="imported-position" />);
  expect(screen.getByDisplayValue("120")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try saving again" })).toBeNull();
});
