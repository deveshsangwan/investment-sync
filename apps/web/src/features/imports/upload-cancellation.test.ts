// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { useImportWorkflow } from "./use-import-workflow";

const attachUpload = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => {
    switch (getFunctionName(reference)) {
      case "imports:createUpload":
        return () =>
          Promise.resolve({
            batchId: "batch",
            uploadUrl: "https://storage.invalid/upload",
          });
      case "imports:attachUpload":
        return attachUpload;
    }
  },
}));

const file = new File(["data"], "statement.csv");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  attachUpload.mockReset();
});

it.each(["reset", "lost ownership"] as const)(
  "ignores upload JSON received after %s",
  async (reason) => {
    let finish: ((value: unknown) => void) | undefined;
    const body = new Promise((resolve) => {
      finish = resolve;
    });
    const json = vi.fn(() => body);
    const fetch = vi.fn((_url: string, _options: RequestInit) =>
      Promise.resolve({
        ok: true,
        json,
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const { result, rerender } = renderHook(
      (owner) => useImportWorkflow(owner),
      { initialProps: true },
    );

    const upload = await act(() =>
      Promise.resolve({
        pending: result.current.upload(file),
      }),
    );
    expect(json).toHaveBeenCalledOnce();
    expect(result.current.isUploading).toBe(true);

    if (reason === "reset") act(() => result.current.reset());
    else rerender(false);

    expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    expect(result.current.batchId).toBe(reason === "reset" ? null : "batch");
    expect(result.current.isUploading).toBe(false);

    finish?.({ storageId: "stale" });
    expect(await upload.pending).toBeNull();
    expect(attachUpload).not.toHaveBeenCalled();
  },
);

it("preserves upload errors on ownership loss and clears them on an explicit reset", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ storageId: "" }))
    .mockResolvedValueOnce(Response.json({ storageId: "valid" }));
  vi.stubGlobal("fetch", fetch);
  const { result, rerender } = renderHook((owner) => useImportWorkflow(owner), {
    initialProps: true,
  });

  await act(async () => {
    await result.current.upload(file);
  });
  rerender(false);
  expect(result.current.error).toContain("response was invalid");
  expect(attachUpload).not.toHaveBeenCalled();

  act(() => result.current.reset());
  expect(result.current.error).toBeNull();
  rerender(true);
  await act(async () => {
    expect(await result.current.upload(file)).toBe("batch");
  });
  expect(attachUpload).toHaveBeenCalledWith({
    batchId: "batch",
    storageId: "valid",
  });
});
