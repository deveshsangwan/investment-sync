// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SelectField } from "@/components/ui/select-field";
import type { HoldingsView } from "@/components/holdings-navigation";
import { HoldingsClient } from "./holdings-client";

const saveView = vi.fn<(view: HoldingsView) => void>();
const positions = [
  { accountId: "a", accountName: "Shared", instrumentName: "First" },
  { accountId: "b", accountName: "Shared", instrumentName: "Second" },
  { accountId: "c", accountName: "all", instrumentName: "Third" },
  { accountId: "a", accountName: "Shared", instrumentName: "Fourth" },
].map((position) => ({
  ...position,
  id: position.instrumentName,
  assetClass: "cash",
  currency: "INR",
  currentValueInInr: 100,
  snapshotDate: "2026-07-01",
}));

vi.mock("@/app/convex-provider", () => ({
  ConvexSessionGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/import-statement-button", () => ({
  ImportStatementButton: () => null,
}));
vi.mock("@/app/query-cache-provider", () => ({
  useCachedQuery: () => ({ current: positions, exited: [] }),
}));
vi.mock("@/components/holdings-navigation", () => ({
  useHoldingsNavigation: () => ({
    saveView,
    savedView: saveView.mock.lastCall?.[0],
    isReturningToHoldings: Boolean(saveView.mock.lastCall),
  }),
}));
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    onNavigate,
  }: {
    children: ReactNode;
    href: string;
    onNavigate: () => void;
  }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        onNavigate();
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    label,
    value,
    options,
    onChange,
  }: ComponentProps<typeof SelectField>) => (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map(([id, name]) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  ),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  saveView.mockClear();
});

it("distinguishes accounts with matching names and restores the selected ID on return", () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const { unmount } = render(<HoldingsClient />);
  const account = screen.getByLabelText("Account");
  const labels = within(account)
    .getAllByRole("option", { name: /Shared/ })
    .map((option) => option.textContent);
  expect(new Set(labels).size).toBe(2);

  fireEvent.change(account, { target: { value: "b" } });
  expect(screen.queryByText("First")).toBeNull();
  fireEvent.click(within(screen.getByRole("table")).getByText("Second"));
  expect(saveView).toHaveBeenCalledWith(
    expect.objectContaining({ account: "b" }),
  );

  unmount();
  render(<HoldingsClient />);
  expect(screen.queryByText("First")).toBeNull();
  expect(within(screen.getByRole("table")).getByText("Second")).toBeTruthy();
});

it("filters an account named all separately from All accounts", () => {
  render(<HoldingsClient />);
  const account = screen.getByLabelText("Account");
  const selected = within(account).getByRole<HTMLOptionElement>("option", {
    name: "all",
  });
  fireEvent.change(account, { target: { value: selected.value } });
  expect(screen.queryByText("Second")).toBeNull();
  expect(within(screen.getByRole("table")).getByText("Third")).toBeTruthy();

  fireEvent.change(account, {
    target: {
      value: within(account).getByRole<HTMLOptionElement>("option", {
        name: "All accounts",
      }).value,
    },
  });
  expect(within(screen.getByRole("table")).getByText("Second")).toBeTruthy();
});
