// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseExactImportFile } from "../../importers/src/index";

const { exec, readFile, writeFile } = vi.hoisted(() => ({
  exec: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({ readFile, writeFile }));
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");

  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: exec }) };
});

const verifyImports = () =>
  import("../../../scripts/convex-development/verify-imports.mjs");
const verifyCapacity = () =>
  import("../../../scripts/convex-development/verify-publication-capacity.mjs");

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  readFile.mockResolvedValue(
    "CONVEX_DEPLOYMENT=dev:fake-offline-123 # generated fixture",
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each([verifyImports, verifyCapacity])(
  "%s deployment selection",
  (verify) => {
    it.each(["", "prod:fake-production", "preview:fake-preview"])(
      "refuses %j before invoking the CLI",
      async (target) => {
        readFile.mockResolvedValue(`CONVEX_DEPLOYMENT=${target}`);

        await expect(verify()).rejects.toThrow(
          "Explicit personal development deployment required",
        );
        expect(exec).not.toHaveBeenCalled();
      },
    );
  },
);

function simulateImport(preview) {
  let fileName;
  let uploaded;

  vi.stubGlobal("fetch", async (_url, { body }) => {
    uploaded = parseExactImportFile({ fileName, content: body });
    return Response.json({ storageId: "storage" });
  });

  exec.mockImplementation(async (_command, args) => {
    const name = args[5];
    if (name === "imports:list") throw new Error("UNAUTHENTICATED");

    if (name === "imports:createUpload")
      fileName = JSON.parse(args[6]).fileName;

    const result = {
      "users:ensureCurrent": {},
      "imports:createUpload": {
        uploadUrl: "https://offline.invalid",
        batchId: "batch",
      },
      "imports:attachUpload": {},
      "imports:get": uploaded && {
        status: "parsed",
        rowCount: uploaded.rows.length,
        parserVersion: uploaded.parserVersion,
        warnings: uploaded.warnings,
        previewRowsJson: JSON.stringify(preview(uploaded.rows)),
        fileAvailable: true,
      },
    }[name];

    if (!result) throw new Error(`Unexpected CLI function ${name}`);

    return { stdout: JSON.stringify(result), stderr: "fixture stderr" };
  });
}

it("accepts shorter previews and JSON-normalized rows across all golden files", async () => {
  simulateImport((rows) => rows.slice(0, 3));

  await verifyImports();

  expect(console.log).toHaveBeenCalledWith(
    expect.stringContaining('"fixturesPassed":6'),
  );
});

describe("import verification", () => {
  beforeEach(() => {
    vi.spyOn(process, "argv", "get").mockReturnValue([
      "node",
      "verify-imports.mjs",
      "--transport-only",
    ]);
  });

  it.each([0, 1, 2, 4])(
    "rejects a %i-row preview even when the total is correct",
    async (count) => {
      simulateImport((rows) => rows.slice(0, count));

      await expect(verifyImports()).rejects.toMatchObject({
        code: "ERR_ASSERTION",
        operator: "deepStrictEqual",
      });
    },
  );

  it("checks preview contents in order", async () => {
    simulateImport((rows) => rows.slice(0, 3).reverse());

    await expect(verifyImports()).rejects.toMatchObject({
      code: "ERR_ASSERTION",
      operator: "deepStrictEqual",
    });
  });

  it("runs anonymous and signed checks on the explicit target with a three-row preview", async () => {
    simulateImport((rows) => rows.slice(0, 3));

    await verifyImports();

    expect(exec).toHaveBeenNthCalledWith(
      1,
      "pnpm",
      [
        "--filter",
        "@investment-sync/backend",
        "exec",
        "convex",
        "run",
        "imports:list",
        '{"paginationOpts":{"numItems":10,"cursor":null}}',
        "--deployment",
        "fake-offline-123",
      ],
      { maxBuffer: 4 * 1024 * 1024 },
    );
    expect(exec.mock.calls[1][1].slice(-2)).toEqual([
      "--identity",
      expect.stringContaining("user_fake_import_smoke_"),
    ]);
    expect(process.stderr.write).not.toHaveBeenCalled();
  });
});

it("keeps publication calls anonymous with larger buffers and forwards stderr", async () => {
  for (const rows of [684, 684, 684, 682, 1348]) {
    for (const output of [
      { batchId: "batch", rows, bytes: 672180 },
      { status: "publishing", versionId: "version" },
      { batchStatus: "committed", factsForBatch: rows },
      { status: "committed", versionId: "version" },
    ]) {
      exec.mockResolvedValueOnce({
        stdout: JSON.stringify(output),
        stderr: "fixture diagnostic",
      });
    }
  }

  await verifyCapacity();

  expect(writeFile).toHaveBeenCalledTimes(5);
  expect(JSON.parse(writeFile.mock.calls.at(-1)[1])).toHaveLength(5);

  expect(exec).toHaveBeenNthCalledWith(
    1,
    "pnpm",
    [
      "--filter",
      "@investment-sync/backend",
      "exec",
      "convex",
      "run",
      "testing/publicationCapacity:prepare",
      expect.stringContaining("fake-capacity-"),
      "--deployment",
      "fake-offline-123",
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  expect(process.stderr.write).toHaveBeenCalledWith("fixture diagnostic");
});
