import { describe, expect, it } from "vitest";
import { detectImporter, parseExactImportFile, parseImportFile } from "./index";

const stockHeader =
  "Security,Quantity,Average Cost,Invested Value,Current Value";
const fundHeader = "Fund Name,AMC Name,XIRR,Invested Amt,Current Value";

function holdingsFile(header: string, row: string) {
  return {
    fileName: "holdings.csv",
    content: Buffer.from([header, "OK,1,1,1,2", row].join("\n")),
  };
}

describe.each([stockHeader, fundHeader])("Tickertape %s", (header) => {
  it.each([
    "bad,bad",
    "100,bad",
    "bad,100",
    "1e999,1e999",
    '"1,2,3",100',
    "100,",
    ",100",
  ])(
    "rejects invalid amounts %s before returning a complete snapshot",
    (amounts) => {
      const file = holdingsFile(header, `OLD,2,1,${amounts}`);

      expect(() => parseExactImportFile(file)).toThrow(/Tickertape.*row 3/);
      expect(() => parseImportFile(file)).toThrow(/Tickertape.*row 3/);
    },
  );

  it("rejects a holding with a quantity but no amounts", () => {
    const file = holdingsFile(header, "OLD,2,1,,");
    expect(() => parseExactImportFile(file)).toThrow(/Tickertape.*row 3/);
  });

  it("rejects a populated row with no instrument", () => {
    const file = holdingsFile(header, ",2,1,10,12");
    expect(() => parseExactImportFile(file)).toThrow(/Tickertape.*row 3/);
  });

  it("rejects decimal underflow before filtering zero amounts", () => {
    expect(() =>
      parseExactImportFile(holdingsFile(header, "OLD,2,1,1e-999,0")),
    ).toThrow();
  });

  it("retains formatted rupee amounts and explicit single zeroes", () => {
    const file = holdingsFile(header, 'OLD,2,1,"₹ 1,23,456.78",0');
    expect(parseExactImportFile(file).rows[1]).toMatchObject({
      investedAmount: "123456.78",
      currentValue: "0",
      numericProvenance: {
        investedAmount: "source_decimal",
        currentValue: "source_decimal",
      },
    });
  });

  it("limits detection to the first 2,000 bytes", () => {
    const file = {
      fileName: "holdings.csv",
      content: Buffer.from(" ".repeat(2000) + header),
    };
    expect(detectImporter(file)).toBeUndefined();
  });
});

it("still skips blank stock templates and explicit zero pairs", () => {
  const file = holdingsFile(stockHeader, "BLANK,,,,\nZERO,0,0,0,0");
  expect(parseExactImportFile(file).rows).toMatchObject([{ symbol: "OK" }]);
});

it("leaves header-only stock files empty for batch validation", () => {
  const file = {
    fileName: "empty.csv",
    content: Buffer.from("Security,Quantity,Current Value,Average Cost"),
  };
  expect(parseExactImportFile(file).rows).toEqual([]);
});
