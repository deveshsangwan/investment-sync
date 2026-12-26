import { describe, expect, it } from "vitest";
import { getAppEnv, isSourceWritesPaused } from "./config";

describe("SOURCE_WRITES_PAUSED", () => {
  it("defaults to allowing writes", () => {
    expect(getAppEnv({}).SOURCE_WRITES_PAUSED).toBe(false);
    expect(isSourceWritesPaused({})).toBe(false);
    expect(isSourceWritesPaused({ SOURCE_WRITES_PAUSED: "false" })).toBe(false);
  });

  it("requires an explicit true value to pause writes", () => {
    expect(
      getAppEnv({ SOURCE_WRITES_PAUSED: "true" }).SOURCE_WRITES_PAUSED,
    ).toBe(true);
  });

  it.each(["", "1", "0", "TRUE", "yes"])(
    "rejects ambiguous switch value %j",
    (value) => {
      expect(() =>
        isSourceWritesPaused({ SOURCE_WRITES_PAUSED: value }),
      ).toThrow();
    },
  );
});
