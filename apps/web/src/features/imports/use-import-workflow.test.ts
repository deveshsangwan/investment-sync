import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import {
  duplicateImportMessage,
  errorMessage,
  getBrowserImportFileValidationError,
  getPublicationOutcome,
  importFailureMessage,
} from "./use-import-workflow";

const expectation = { batchId: "selected", previousAttempt: 2 };

describe("import publication tracking", () => {
  it("ignores a stale failure until the selected batch attempt advances", () => {
    expect(
      getPublicationOutcome(expectation, {
        id: "selected",
        publicationAttempt: 2,
        status: "parsed",
        errorMessage: "Earlier publication failed",
      }),
    ).toBe("pending");
  });

  it("ignores updates from a different selected batch", () => {
    expect(
      getPublicationOutcome(expectation, {
        id: "different",
        publicationAttempt: 3,
        status: "committed",
        errorMessage: null,
      }),
    ).toBe("pending");
  });

  it("recognizes success and failure from the next publication attempt", () => {
    expect(
      getPublicationOutcome(expectation, {
        id: "selected",
        publicationAttempt: 3,
        status: "committed",
        errorMessage: null,
      }),
    ).toBe("complete");
    expect(
      getPublicationOutcome(expectation, {
        id: "selected",
        publicationAttempt: 3,
        status: "parsed",
        errorMessage: "Publication failed",
      }),
    ).toBe("failed");
  });
});

describe("import operation failures", () => {
  it("distinguishes duplicate commits from other conflicts", () => {
    expect(errorMessage(new ConvexError({ code: "DUPLICATE_IMPORT" }))).toBe(
      duplicateImportMessage,
    );
    expect(errorMessage(new ConvexError({ code: "CONFLICT" }))).toBe(
      "The data has changed. Reload and try again.",
    );
  });

  it("does not display network or provider messages", () => {
    expect(errorMessage(new Error("fake private storage URL"))).toBe(
      "The import could not be completed. Please try again.",
    );
    expect(
      errorMessage({ data: { message: "fake provider detail" } }),
    ).not.toContain("fake");
  });

  it("keeps recognized expected codes actionable without echoing server text", () => {
    expect(
      errorMessage(
        new ConvexError({
          code: "PUBLISHING_CONFLICT",
          message: "fake provider detail",
        }),
      ),
    ).toBe("Another import is publishing. Retry after it completes.");
  });
});

describe("import file checks", () => {
  it("rejects an empty file before it is uploaded", () => {
    expect(
      getBrowserImportFileValidationError(new File([], "fake.csv")),
    ).toContain("empty");
    expect(
      getBrowserImportFileValidationError(new File(["fake"], "fake.csv")),
    ).toBeNull();
  });

  it("explains a repeated file without parser terms", () => {
    expect(
      importFailureMessage(
        "This file and parser version have already been committed",
      ),
    ).toBe(duplicateImportMessage);
    expect(importFailureMessage("Source file is unavailable")).toBe(
      "Source file is unavailable",
    );
  });
});
