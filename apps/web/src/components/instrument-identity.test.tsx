// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AssetIcon, InstrumentIdentity } from "./instrument-identity";

afterEach(cleanup);

it.each([
  ["us_stock", "MSFT", "Microsoft"],
  ["indian_stock", "HDFCBANK", "HDFC Bank"],
])(
  "keeps %s sample art decorative alongside the ticker and issuer",
  (assetClass, symbol, name) => {
    render(
      <InstrumentIdentity {...{ assetClass, symbol, name }} illustrative />,
    );

    expect(screen.getByText(symbol)).toBeTruthy();
    expect(screen.getByText(name)).toBeTruthy();
    expect(
      screen
        .getByTitle("Illustrative company mark")
        .getAttribute("aria-hidden"),
    ).toBe("true");
    expect(document.querySelector("img")).toBeNull();
  },
);

it("labels funds without a ticker by their asset class and keeps icons decorative", () => {
  const { container } = render(
    <>
      <AssetIcon assetClass="mutual_fund" />
      <InstrumentIdentity
        assetClass="mutual_fund"
        name="Parag Parikh Fund"
        illustrative
      />
    </>,
  );

  expect(screen.getByText("Parag Parikh Fund")).toBeTruthy();
  expect(screen.getByText("Mutual funds")).toBeTruthy();
  expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
});
