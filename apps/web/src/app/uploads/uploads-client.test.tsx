// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UploadsClient } from "./uploads-client";

const batch = {
  id: "batch",
  fileName: "export.csv",
  status: "parsed",
  sourceType: "nps_csv",
  createdAt: 1,
  processedAt: null,
  committedAt: null,
  errorMessage: null,
  fileAvailable: true,
  expiresAt: Date.UTC(2026, 10, 2),
  warnings: [],
  rowCount: 1,
  publicationAttempt: 3,
};
const history = vi.fn<() => unknown[]>();
const review = vi.fn<() => unknown>();
const commit = vi.fn();
const retry = vi.fn();
const reserve = vi.fn();
vi.mock("@/app/convex-provider", () => ({ ConvexSessionGate: () => null }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return;
    const name = getFunctionName(ref);
    if (name === "users:current") return { role: "owner" };
    if (name === "imports:get") return history()[0];
    if (name === "imports:review") return review();
    throw new Error(name);
  },
  usePaginatedQuery: () => ({ results: history(), status: "Exhausted" }),
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    if (name === "imports:commit") return commit;
    if (name === "imports:retryParse") return retry;
    if (name === "imports:createUpload") return reserve;
    if (name === "imports:attachUpload") return vi.fn();
    throw new Error(name);
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  history.mockReturnValue([batch]);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

it("withdraws both retry actions when stored bytes reach the retention deadline", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(batch.expiresAt - 1000);
  history.mockReturnValue([
    { ...batch, status: "failed", errorMessage: "Parse failed" },
  ]);
  render(<UploadsClient />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retry parsing" }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(retry).toHaveBeenCalledWith({ batchId: "batch" });
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(
    screen.queryByRole("button", { name: /Retry parsing|Try again/ }),
  ).toBeNull();
  expect(screen.getByText("Source file unavailable")).toBeTruthy();
});

it("reschedules a full 30-day retention period beyond the browser timeout limit", () => {
  vi.useFakeTimers();
  const retention = 30 * 24 * 60 * 60 * 1000;
  vi.setSystemTime(batch.expiresAt - retention);
  history.mockReturnValue([{ ...batch, status: "failed" }]);
  render(<UploadsClient />);

  act(() => {
    vi.advanceTimersByTime(retention - 1);
  });
  expect(screen.getByRole("button", { name: "Retry parsing" })).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(screen.queryByRole("button", { name: "Retry parsing" })).toBeNull();
});

it("directs failed manual batches to the latest policy form instead of applying an old draft", () => {
  history.mockReturnValue([
    {
      ...batch,
      sourceType: "manual_snapshot",
      expiresAt: null,
      fileAvailable: false,
      errorMessage: "Previous attempt failed",
    },
  ]);
  render(<UploadsClient />);
  expect(screen.queryByRole("button", { name: /Review export/ })).toBeNull();
  expect(
    screen.getByRole("link", { name: "View policies" }).getAttribute("href"),
  ).toBe("/holdings/manual");
});

it("shows an incomplete migrated upload without claiming that a parser is running", () => {
  history.mockReturnValue([
    { ...batch, status: "uploaded", fileAvailable: false, rowCount: 0 },
  ]);
  render(<UploadsClient />);
  expect(screen.getByText("Upload not processed")).toBeTruthy();
  expect(screen.queryByText("Preparing")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry parsing" })).toBeNull();
});

it("prioritizes an active parse over an earlier processing timestamp", () => {
  history.mockReturnValue([
    { ...batch, status: "parsing", processedAt: 123, rowCount: 0 },
  ]);
  render(<UploadsClient />);
  expect(screen.getByText("Preparing")).toBeTruthy();
  expect(screen.queryByText("Ready to review")).toBeNull();
});

it("blocks an invalid selection and allows a replacement CSV through to reservation", async () => {
  history.mockReturnValue([]);
  reserve.mockRejectedValueOnce(new Error("stop before network"));
  const { container } = render(<UploadsClient />);
  const input = container.querySelector("input[type=file]");
  if (!input) throw new Error("Missing upload input");
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "Review file",
  });
  fireEvent.change(input, { target: { files: [new File([], "empty.csv")] } });
  expect(screen.getByRole("alert").textContent).toContain("empty");
  expect(button.disabled).toBe(true);

  fireEvent.change(input, {
    target: { files: [new File(["csv"], "test.csv", { type: "text/csv" })] },
  });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() =>
    expect(reserve).toHaveBeenCalledWith({
      fileName: "test.csv",
      mimeType: "text/csv",
      sizeBytes: 3,
    }),
  );
});

it("reviews validated rows, reconfirms changes, and shows the committed subscription count", async () => {
  const common = {
    sourceType: "nps_csv",
    metadata: {},
    currency: "INR",
    numericProvenance: {},
    source: {
      group: "report",
      priority: 1,
      completeness: "complete",
      granularity: "instrument",
    },
    accountName: "Account",
    provider: "Fund",
    assetClass: "nps",
  };
  const rowsJson = JSON.stringify([
    {
      ...common,
      kind: "holding",
      instrumentName: " ",
      quantity: "0.5",
      investedAmount: "10",
      currentValue: "12.25",
    },
    {
      ...common,
      kind: "source_snapshot",
      sourceGroup: "report",
      completeness: "complete",
    },
    {
      ...common,
      kind: "transaction",
      instrumentName: " ",
      type: "buy",
      amount: "2",
      tradeDate: "2026-04-03",
    },
    {
      ...common,
      kind: "valuation",
      valuationDate: "2026-03-03",
      investedAmount: "10",
      currentValue: "0.25",
      currency: "BTC",
    },
  ]);
  const parsed = { ...batch, rowCount: 4 };
  history.mockReturnValue([parsed]);
  review.mockReturnValue({
    duplicate: false,
    changes: [],
    sequence: 5,
    rowsJson,
  });
  commit.mockResolvedValue({ status: "committed" });

  const { rerender } = render(<UploadsClient />);
  fireEvent.click(screen.getByRole("button", { name: "Review export.csv" }));
  expect(screen.getByText("Portfolio holding")).toBeTruthy();
  expect(screen.getByText(/0.5 units/)).toBeTruthy();
  expect(screen.getByText("₹12.25")).toBeTruthy();
  expect(screen.getByText(/Upload date · Complete report/)).toBeTruthy();
  expect(screen.getByText("Portfolio transaction")).toBeTruthy();
  expect(screen.getByText(/Buy · 03 Apr 2026/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "View all file rows" }));
  expect(screen.getByText("0.25 BTC")).toBeTruthy();

  review.mockReturnValue({
    duplicate: false,
    changes: [],
    sequence: 6,
    rowsJson,
  });
  rerender(<UploadsClient />);
  expect(screen.queryByRole("button", { name: "Apply import" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm updated review" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Apply import" }));
  expect(commit).toHaveBeenCalledWith({
    batchId: "batch",
    reviewedSequence: 6,
  });

  history.mockReturnValue([
    { ...parsed, status: "committed", committedAt: 100 },
  ]);
  rerender(<UploadsClient />);
  expect(screen.getByText("4 rows from export.csv.")).toBeTruthy();
});
