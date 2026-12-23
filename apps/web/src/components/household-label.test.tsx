// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { HouseholdLabel, HouseholdSlotProvider } from "./household-label";

const mocks = vi.hoisted(() => {
  const data: Record<string, unknown> = {};

  return { data };
});
vi.mock("@/app/query-cache-provider", () => ({
  useCachedQuery: (query: Parameters<typeof getFunctionName>[0]) =>
    mocks.data[getFunctionName(query)],
}));

afterEach(cleanup);

function renderLabel(role: "owner" | "viewer") {
  render(
    <HouseholdSlotProvider value={document.body}>
      <HouseholdLabel role={role} />
    </HouseholdSlotProvider>,
  );
}

it("tells a viewer whose portfolio is open", () => {
  mocks.data = {
    "households:members": [
      { id: "1", email: "viewer@example.invalid", role: "viewer" },
      { id: "2", email: "owner@example.invalid", role: "owner" },
    ],
  };
  renderLabel("viewer");

  expect(screen.getByText("Shared by owner@example.invalid")).toBeTruthy();
});

it("labels an owner's portfolio only when they belong to another household", () => {
  mocks.data = { "households:list": [{ id: "1" }] };
  renderLabel("owner");
  expect(screen.queryByRole("link")).toBeNull();
  cleanup();

  mocks.data = { "households:list": [{ id: "1" }, { id: "2" }] };
  renderLabel("owner");
  expect(screen.getByText("Your portfolio")).toBeTruthy();
});
