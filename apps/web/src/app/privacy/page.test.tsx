// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import PrivacyPage from "./page";

vi.mock("@/components/public-header", () => ({ PublicHeader: () => null }));

it("discloses the current database and storage provider separately from recovery copies", () => {
  render(<PrivacyPage />);

  const disclosure = screen
    .getByRole("heading", { name: "Service providers" })
    .closest("section")?.textContent;
  expect(disclosure).toMatch(/Convex .*database .*private file storage/);
  expect(disclosure).toMatch(/Supabase .*recovery/);
});
