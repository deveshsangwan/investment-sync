// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DisplayAmount, HideAmountsButton, Money } from "./amounts";

const key = "investment-sync.amounts-hidden";

function Amounts() {
  return (
    <>
      <HideAmountsButton />
      <Money value={123} />
      <DisplayAmount value={456.78} />
    </>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  fireEvent(window, new StorageEvent("storage", { key: null }));
  cleanup();
});

it("updates all amounts when another tab hides them or clears storage", () => {
  render(<Amounts />);
  expect(screen.getByText("₹123")).toBeTruthy();

  window.localStorage.setItem(key, "true");
  fireEvent(window, new StorageEvent("storage", { key, newValue: "true" }));
  expect(screen.getAllByText("••••••")).toHaveLength(2);
  expect(
    screen
      .getByRole("button", { name: "Show amounts" })
      .getAttribute("aria-pressed"),
  ).toBe("true");

  window.localStorage.clear();
  fireEvent(window, new StorageEvent("storage", { key: null }));
  expect(screen.getByText("₹123")).toBeTruthy();
});

it("lets the user mask values in this tab when storage writes fail", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Quota exceeded");
  });
  render(<Amounts />);
  fireEvent.click(screen.getByRole("button", { name: "Hide amounts" }));
  expect(screen.getAllByText("••••••")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Show amounts" }));
  expect(screen.getByText("₹123")).toBeTruthy();
});

it("starts masked and stays interactive when storage access is blocked", () => {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Access denied");
  });
  render(<Amounts />);
  expect(screen.getAllByText("••••••")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Show amounts" }));
  expect(screen.getByText("₹123")).toBeTruthy();
});
