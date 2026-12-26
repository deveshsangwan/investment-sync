/// <reference types="jest" />
import {
  act,
  fireEvent,
  renderHook,
  waitFor,
} from "@testing-library/react-native";
import { useColorScheme } from "react-native";
import {
  buildPortfolioPublication,
  valuePortfolioPublication,
} from "../../../packages/portfolio-domain/src/index";
import DashboardScreen from "../app/index";
import HoldingsScreen from "../app/holdings";
import { useTheme } from "../src/theme";
import { renderScreen } from "./render-screen";
import { mockPush } from "./setup";
import { testTransport } from "./transport";

function portfolioViews() {
  const publication = buildPortfolioPublication({
    existingFacts: [],
    batch: {
      id: "fake-native-batch",
      parserVersion: "fake-native-v1",
      sequence: 1,
      fallbackDate: "2026-05-16",
      rows: ["Broker one", "Broker two"].map((accountName, index) => ({
        kind: "holding",
        sourceType: "manual_snapshot",
        sourceDate: "2026-05-16",
        accountName,
        provider: "Fake broker",
        instrumentName: "Fake Company",
        symbol: "FAKECO",
        assetClass: "indian_stock",
        currency: "INR",
        investedAmount: index === 0 ? "200.25" : "150.5",
        currentValue: index === 0 ? "250.25" : "125.5",
        pnlAmount: index === 0 ? "50" : "-25",
        pnlPercent: index === 0 ? 25 : -16.61,
        source: {
          group: "Fake",
          completeness: "complete",
          granularity: "instrument",
          priority: 0,
        },
        numericProvenance: {},
        metadata: {},
      })),
    },
  });

  return valuePortfolioPublication(publication.projection, {
    status: "stale",
    rate: "1",
    fetchedAt: "2026-05-16T00:00:00Z",
    provider: "frankfurter",
  });
}

test("overview renders a loading state until a subscription returns, then navigates to holdings", async () => {
  const screen = renderScreen(<DashboardScreen />);
  await screen.findByLabelText("Loading portfolio");
  expect(screen.queryByText("Current value")).toBeNull();

  act(() =>
    testTransport.publish("portfolio:overview", portfolioViews().overview),
  );
  await screen.findByText("Current value");
  expect(screen.getByText("As of 16 May 2026")).toBeTruthy();
  expect(screen.getAllByText("₹376").length).toBeGreaterThan(0);
  fireEvent.press(screen.getByRole("button", { name: "Browse holdings" }));
  expect(mockPush).toHaveBeenCalledWith("/holdings");
});

test("the real provider's error boundary retries a failed overview subscription", async () => {
  testTransport.publish("portfolio:overview", new Error("Fake query outage"));
  const errorLog = jest
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  try {
    const screen = renderScreen(<DashboardScreen />);
    await screen.findByText("Portfolio unavailable");
    const clientsBeforeRetry = testTransport.createdClients;
    testTransport.publish("portfolio:overview", portfolioViews().overview);
    fireEvent.press(
      screen.getByRole("button", { name: "Try connecting again" }),
    );

    await screen.findByText("Current value");
    await waitFor(() =>
      expect(testTransport.createdClients).toBeGreaterThan(clientsBeforeRetry),
    );
    expect(screen.queryByText("Portfolio unavailable")).toBeNull();
  } finally {
    errorLog.mockRestore();
  }
});

test("an empty allocation explains how to import", async () => {
  const { overview } = portfolioViews();
  testTransport.publish("portfolio:overview", {
    ...overview,
    summary: { ...overview.summary, allocationByAssetClass: [] },
  });
  const screen = renderScreen(<DashboardScreen />);

  await screen.findByText(
    "Import data on the web app to build your allocation.",
  );
});

test("holdings keeps the same instrument in two accounts as separate positions", async () => {
  testTransport.publish("portfolio:positions", portfolioViews().positions);
  const screen = renderScreen(<HoldingsScreen />);

  await screen.findByText("Broker one · Indian Stock");
  expect(screen.getByText("Broker two · Indian Stock")).toBeTruthy();
  expect(screen.getAllByText("FAKECO")).toHaveLength(2);
  expect(screen.getAllByText("As of 16 May 2026")).toHaveLength(2);
  expect(screen.getByLabelText("FAKECO, ₹250, return 25%")).toBeTruthy();
  expect(screen.getByLabelText("FAKECO, ₹126, return -16.61%")).toBeTruthy();
});

test("the theme follows the device from light to dark", () => {
  const scheme = jest.mocked(useColorScheme);
  const { result, rerender } = renderHook(useTheme);
  const light = result.current;
  expect(light.isDark).toBe(false);

  try {
    scheme.mockReturnValue("dark");
    rerender(undefined);
    expect(result.current.isDark).toBe(true);
    expect(result.current.background).not.toBe(light.background);
  } finally {
    scheme.mockReturnValue("light");
  }
});

test.each([
  { pnl: 10, label: "10%", icon: "arrow-up", tone: "positive" },
  { pnl: -10, label: "-10%", icon: "arrow-down", tone: "negative" },
  { pnl: 0, label: "0%", icon: "remove", tone: "mutedForeground" },
  { pnl: null, label: "Unavailable", icon: "remove", tone: "mutedForeground" },
] as const)(
  "holdings pairs $label with the $icon indicator",
  async ({ pnl, label, icon, tone }) => {
    const { result } = renderHook(useTheme);
    const color = result.current[tone];
    const [position] = portfolioViews().positions.current;
    testTransport.publish("portfolio:positions", {
      current: [{ ...position, pnlAmountInInr: pnl, pnlPercent: pnl }],
      exited: [],
    });

    const screen = renderScreen(<HoldingsScreen />);
    expect(await screen.findByText(label)).toHaveStyle({ color });
    expect(screen.UNSAFE_getByProps({ name: icon, color })).toBeTruthy();
  },
);

test("holdings shows loading, failure, retry and the empty state through the provider", async () => {
  const screen = renderScreen(<HoldingsScreen />);
  await screen.findByLabelText("Loading holdings");
  const errorLog = jest
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  try {
    act(() =>
      testTransport.publish("portfolio:positions", new Error("Fake outage")),
    );
    await screen.findByText("Portfolio unavailable");
    testTransport.publish("portfolio:positions", { current: [], exited: [] });
    fireEvent.press(
      screen.getByRole("button", { name: "Try connecting again" }),
    );

    await screen.findByText("No committed holdings");
  } finally {
    errorLog.mockRestore();
  }
});
