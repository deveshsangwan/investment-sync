// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { Id } from "@investment-sync/backend/api";
import { ConvexError } from "convex/values";
import userEvent from "@testing-library/user-event";
import { HouseholdManagement } from "./household-management";
import { AccountManagement } from "./account-management";
import { AcceptInvitation } from "./accept-invitation";

const mocks = vi.hoisted(() => ({
  mutation: vi.fn<(...args: unknown[]) => Promise<null>>(),
  action:
    vi.fn<
      (...args: unknown[]) => Promise<{ token: string; inviteId: string }>
    >(),
  query: vi.fn<(name: string, args?: unknown) => unknown>(),
}));
vi.mock("convex/react", () => ({
  useMutation: () => mocks.mutation,
  useAction: () => mocks.action,
}));
vi.mock("../../app/query-cache-provider", () => ({
  useCachedQuery: (
    query: Parameters<typeof getFunctionName>[0],
    args?: unknown,
  ) => mocks.query(getFunctionName(query), args),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

// Fake IDs cross the Convex client boundary; no persisted fixture is used.
const householdId = "fake-household" as Id<"households">;
const userId = "fake-owner" as Id<"users">;
const viewerId = "fake-viewer" as Id<"users">;
const memberId = "fake-member" as Id<"householdMembers">;
const current = {
  id: userId,
  householdId,
  householdName: "Fake household",
  role: "owner" as const,
  email: "owner@example.invalid",
};
const account = {
  id: "fake-account",
  name: "Fake account",
  provider: "Fake broker",
  accountType: "indian_stock",
  currency: "INR" as const,
  isArchived: false,
};

const invite = {
  id: "fake-invite",
  email: "pending@example.invalid",
  expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
};
let pending: (typeof invite)[];

beforeEach(() => {
  pending = [invite];
  mocks.mutation.mockReset().mockResolvedValue(null);
  mocks.action
    .mockReset()
    .mockResolvedValue({ token: "a".repeat(64), inviteId: invite.id });
  mocks.query.mockReset().mockImplementation((name: string) => {
    const data: Record<string, unknown> = {
      "households:list": [
        {
          id: householdId,
          name: "Fake household",
          role: "owner",
          isCurrent: true,
        },
      ],
      "households:members": [
        { id: "owner-member", userId, email: current.email, role: "owner" },
        {
          id: memberId,
          userId: viewerId,
          email: "viewer@example.invalid",
          role: "viewer",
        },
      ],
      "households:pendingInvites": pending,
    };
    return data[name];
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("lets an owner create a usable link and revoke a pending invitation", async () => {
  render(<HouseholdManagement current={current} />);
  expect(screen.getByText("Active · Viewer")).toBeTruthy();
  await createLink(invite.email);
  expect(mocks.action).toHaveBeenCalledWith({ email: invite.email });
  const link =
    await screen.findByLabelText<HTMLInputElement>("Invitation link");
  expect(link.value).toBe(
    `${window.location.origin}/join#invite=${"a".repeat(64)}`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith({ inviteId: "fake-invite" }),
  );
});

async function createLink(email: string) {
  fireEvent.change(screen.getByLabelText("Invitee email"), {
    target: { value: email },
  });
  const create = screen.getByRole("button", { name: "Create invitation link" });
  await act(async () => {
    fireEvent.click(create);
    await mocks.action.mock.results.at(-1)?.value;
  });
}

it("keeps a new link visible until its own invitation is revoked", async () => {
  pending = [
    { ...invite, id: "older", email: "other@example.invalid" },
    invite,
  ];
  const view = render(<HouseholdManagement current={current} />);

  await createLink(invite.email);
  const [older] = screen.getAllByRole("button", { name: "Revoke" });
  if (!older) throw new Error("Missing older invite");
  fireEvent.click(older);
  await screen.findByText("Invitation revoked.");
  expect(screen.getByLabelText("Invitation link")).toBeTruthy();

  pending = [invite];
  view.rerender(<HouseholdManagement current={current} />);
  fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
  await waitFor(() =>
    expect(screen.queryByLabelText("Invitation link")).toBeNull(),
  );
});

it("only offers the exact pending link, including after replacement for the same email", async () => {
  pending = [];
  const view = render(<HouseholdManagement current={current} />);
  await createLink(invite.email);
  expect(screen.queryByLabelText("Invitation link")).toBeNull();

  pending = [invite];
  view.rerender(<HouseholdManagement current={current} />);
  expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();

  pending = [{ ...invite, id: "replacement" }];
  view.rerender(<HouseholdManagement current={current} />);
  expect(screen.queryByLabelText("Invitation link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
});

it("removes a link when another session revokes or accepts it", async () => {
  const view = render(<HouseholdManagement current={current} />);
  await createLink(invite.email);
  expect(screen.getByLabelText("Invitation link")).toBeTruthy();

  pending = [];
  view.rerender(<HouseholdManagement current={current} />);
  expect(screen.queryByLabelText("Invitation link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
});

it("requires confirmation for removal and typed confirmation before ownership transfer", async () => {
  render(<HouseholdManagement current={current} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(mocks.mutation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Transfer ownership" }));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Confirm transfer" })
      .disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Confirmation"), {
    target: { value: "TRANSFER" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm transfer" }));
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith({
      memberId,
      confirm: "TRANSFER",
    }),
  );
});

it("shows viewers members and accounts without owner management controls or invite queries", () => {
  render(
    <>
      <HouseholdManagement
        current={{ ...current, id: viewerId, role: "viewer" }}
      />
      <AccountManagement accounts={[account]} isOwner={false} />
    </>,
  );
  expect(screen.getByText("Fake account")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Create invitation link" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  expect(mocks.query.mock.calls.map(([name]) => name)).not.toContain(
    "households:pendingInvites",
  );
});

it("renames and archives an account and offers unarchive for saved accounts", async () => {
  const user = userEvent.setup();
  const view = render(<AccountManagement accounts={[account]} isOwner />);
  await user.click(screen.getByRole("button", { name: "Rename" }));
  fireEvent.change(screen.getByLabelText("Account name"), {
    target: { value: "New name" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith({
      accountKey: account.id,
      name: "New name",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith({
      accountKey: account.id,
      isArchived: true,
    }),
  );
  view.rerender(
    <AccountManagement accounts={[{ ...account, isArchived: true }]} isOwner />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Unarchive" })
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
  await waitFor(() =>
    expect(mocks.mutation).toHaveBeenCalledWith({
      accountKey: account.id,
      isArchived: false,
    }),
  );
});

it("accepts only after a click and keeps failed invitations retryable with an actionable error", async () => {
  mocks.mutation.mockRejectedValueOnce(
    new ConvexError({
      code: "INVALID_INVITE",
      message: "Ask the owner for a new link.",
    }),
  );
  render(<AcceptInvitation token={"b".repeat(64)} />);
  expect(mocks.mutation).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Accept invitation as viewer" }),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Ask the owner for a new link.",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Accept invitation as viewer" }),
  );
  await screen.findByRole("link", { name: "Open household accounts" });
  expect(mocks.mutation).toHaveBeenLastCalledWith({ token: "b".repeat(64) });
});

it("removes the selected viewer only after explicit confirmation", async () => {
  render(<HouseholdManagement current={current} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(mocks.mutation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm removal" }));
  const outcome = await screen.findByText("Member removed.");
  expect(outcome.closest('[role="status"]')).toBeTruthy();
  expect(mocks.mutation).toHaveBeenCalledWith({ memberId });
});

it("refreshes the pending list at expiry while an owner leaves Settings open", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-31T00:00:00.000Z"));
  const expiresAt = Date.now() + 1000;
  const originalQuery = mocks.query.getMockImplementation();
  if (!originalQuery) throw new Error("Missing query fixture");
  mocks.query.mockImplementation((name, args) => {
    if (name !== "households:pendingInvites") return originalQuery(name, args);
    if (
      args &&
      typeof args === "object" &&
      "now" in args &&
      typeof args.now === "number" &&
      args.now < expiresAt
    )
      return [{ id: invite.id, email: "expiring@example.invalid", expiresAt }];
    return [];
  });
  render(<HouseholdManagement current={current} />);
  await createLink("expiring@example.invalid");
  expect(screen.getByText("expiring@example.invalid")).toBeTruthy();
  expect(screen.getByLabelText("Invitation link")).toBeTruthy();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.queryByText("expiring@example.invalid")).toBeNull();
  expect(screen.queryByLabelText("Invitation link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
  expect(screen.getByText("No pending invitations.")).toBeTruthy();
});
