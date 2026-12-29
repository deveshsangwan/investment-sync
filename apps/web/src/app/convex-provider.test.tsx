// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConvexAppProvider, ConvexSessionGate } from "./convex-provider";

const session = vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://test.convex.cloud");
  return {
    clerk: {
      isLoaded: true,
      isSignedIn: true,
      userId: "user",
      sessionId: "session",
    },
    authenticated: true,
    loading: false,
    ensure: vi.fn<() => Promise<void>>(),
  };
});
vi.mock("@clerk/nextjs", () => ({ useAuth: () => session.clerk }));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
vi.mock("convex/react", () => ({
  ConvexReactClient: class {},
  useConvexAuth: () => {
    const [isAuthenticated] = useState(session.authenticated);
    return { isLoading: session.loading, isAuthenticated };
  },
  useMutation: () => session.ensure,
  useQuery: () => ({ householdId: "household", role: "owner" }),
}));
vi.mock("convex/react-clerk", () => ({
  ConvexProviderWithClerk: ({ children }: { children: ReactNode }) => children,
}));

function App() {
  return (
    <ConvexAppProvider>
      <ConvexSessionGate loading="Connecting">Portfolio</ConvexSessionGate>
    </ConvexAppProvider>
  );
}

beforeEach(() => {
  session.clerk = {
    isLoaded: true,
    isSignedIn: true,
    userId: "user",
    sessionId: "session",
  };
  session.authenticated = true;
  session.loading = false;
  session.ensure.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);
afterAll(() => {
  vi.unstubAllEnvs();
});

it.each(["userId", "sessionId"] as const)(
  "provisions again when Clerk changes %s",
  async (key) => {
    const { rerender } = render(<App />);
    await screen.findByText("Portfolio");

    session.clerk[key] = "replacement";
    rerender(<App />);
    expect(screen.getByText("Connecting")).toBeTruthy();
    await screen.findByText("Portfolio");
    expect(session.ensure).toHaveBeenCalledTimes(2);
  },
);

it("waits for authentication and retries failed provisioning", async () => {
  session.clerk.isLoaded = false;
  session.ensure.mockRejectedValueOnce(new Error("provisioning failed"));
  const { rerender } = render(<App />);
  expect(session.ensure).not.toHaveBeenCalled();

  session.clerk.isLoaded = true;
  rerender(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByText("Portfolio");
  expect(session.ensure).toHaveBeenCalledTimes(2);
});

it.each(["online", "manual"])(
  "remounts failed authentication on %s recovery",
  async (trigger) => {
    session.authenticated = false;
    render(<App />);
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(session.ensure).not.toHaveBeenCalled();

    session.authenticated = true;
    if (trigger === "online") fireEvent(window, new Event("online"));
    else fireEvent.click(retry);

    await screen.findByText("Portfolio");
    expect(session.ensure).toHaveBeenCalledTimes(1);
  },
);

it("ignores a stale provisioning response after authentication resumes", async () => {
  let complete: () => void = () => {
    throw new Error("Missing request");
  };
  const pending = new Promise<void>((resolve) => {
    complete = resolve;
  });
  session.ensure
    .mockReturnValueOnce(pending)
    .mockRejectedValueOnce(new Error("provisioning failed"));
  const { rerender } = render(<App />);
  session.loading = true;
  rerender(<App />);
  session.loading = false;
  rerender(<App />);
  await screen.findByRole("alert");

  await act(async () => {
    complete();
    await pending;
  });

  expect(screen.getByRole("alert").textContent).toContain(
    "could not be prepared",
  );
  expect(screen.queryByText("Portfolio")).toBeNull();
});
