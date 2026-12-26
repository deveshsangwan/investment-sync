// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { HouseholdLabel, HouseholdSlotProvider } from "./household-label";

const mocks = vi.hoisted(() => {
  const data: Record<string, unknown> = {};

  return { data, select: vi.fn(() => Promise.resolve(null)), replace: vi.fn() };
});
vi.mock("@/app/query-cache-provider", () => ({
  useCachedQuery: (query: Parameters<typeof getFunctionName>[0]) =>
    mocks.data[getFunctionName(query)],
}));

vi.mock("convex/react", () => ({ useMutation: () => mocks.select }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
}));
afterEach(cleanup);

function renderLabel(role: "owner" | "viewer") {
  render(
    <HouseholdSlotProvider value={document.body}>
      <HouseholdLabel role={role} />
    </HouseholdSlotProvider>,
  );
}

it("reveals the owner only inside the selector and switches households", async () => {
  mocks.data = {
    "households:list": [
      {
        id: "1",
        role: "viewer",
        isCurrent: true,
        ownerEmail: "owner@example.invalid",
      },
      {
        id: "2",
        role: "owner",
        isCurrent: false,
        ownerEmail: "viewer@example.invalid",
      },
    ],
  };
  renderLabel("viewer");
  const trigger = screen.getByRole("button", { name: "Shared portfolio" });
  expect(screen.queryByText("owner@example.invalid")).toBeNull();
  fireEvent.click(trigger);
  expect(screen.getByText("owner@example.invalid")).toBeTruthy();
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(screen.queryByText("owner@example.invalid")).toBeNull();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: /My portfolio/ }));
  expect(mocks.select).toHaveBeenCalledWith({ householdId: "2" });
  await vi.waitFor(() =>
    expect(mocks.replace).toHaveBeenCalledWith("/dashboard"),
  );
});

it("labels an owner's portfolio only when they belong to another household", () => {
  mocks.data = { "households:list": [{ id: "1" }] };
  renderLabel("owner");
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();

  mocks.data = { "households:list": [{ id: "1" }, { id: "2" }] };
  renderLabel("owner");
  expect(screen.getByText("My portfolio")).toBeTruthy();
});
