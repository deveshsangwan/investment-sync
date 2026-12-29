import { describe, expect, it } from "vitest";
import { parserGoldenFixtures } from "./golden-fixtures";
import { parseExactImportFile } from "./index";
import { canonicalizeDecimal, decimalToDisplayNumber } from "./numeric";

describe("exact decimal boundaries", () => {
  it.each(["1e-9999999999999999", "-0.01e-9999999999999999"])(
    "rejects a nonzero significand that underflows to zero: %s",
    (value) => {
      expect(() => canonicalizeDecimal(value)).toThrow(
        /outside the supported source range/,
      );
    },
  );

  it("accepts genuine zero with an extreme exponent", () => {
    expect(canonicalizeDecimal("-0.00e-9999999999999999")).toBe("0");
  });

  it("keeps the full 128-digit integer even when Float64 rounds it to 1e128", () => {
    const amount = "9".repeat(128);
    const file = {
      fileName: "stocks.csv",
      content: Buffer.from(
        `Security,Quantity,Average Cost,Invested Value,Current Value\nABC,1,1,1,${amount}`,
      ),
    };

    expect(decimalToDisplayNumber(amount)).toBe(1e128);
    expect(parseExactImportFile(file).rows[0]).toMatchObject({
      currentValue: amount,
      numericProvenance: { currentValue: "source_decimal" },
    });
  });

  it("derives NPS investment from unrounded source cells at the upper bound", () => {
    const fixture = parserGoldenFixtures().find(
      ({ expected }) => expected.sourceType === "nps_csv",
    );
    if (!fixture) throw new Error("Missing NPS fixture");

    const amount = "9".repeat(128);
    const content = Buffer.from(
      fixture.file.content
        .toString()
        .replace("Rs 900,Rs 0", `Rs ${amount},Rs 0`),
    );

    expect(
      parseExactImportFile({ ...fixture.file, content }).rows[0],
    ).toMatchObject({
      investedAmount: amount,
      numericProvenance: { investedAmount: "derived_decimal" },
    });
  });

  it.each(["1e128", "9".repeat(129), "Infinity"])(
    "rejects noncanonical display input %s",
    (text) => {
      expect(() => decimalToDisplayNumber(text)).toThrow();
    },
  );
});
