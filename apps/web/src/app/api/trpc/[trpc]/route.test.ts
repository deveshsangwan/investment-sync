import { beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  context: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.auth }));
vi.mock("@investment-sync/api", async () => {
  const { initTRPC } = await import("@trpc/server");
  const t = initTRPC.create();

  return {
    appRouter: t.router({
      read: t.procedure.query(() => null),
      write: t.procedure.mutation(() => null),
    }),
    createApiContext: mocks.context,
  };
});

beforeEach(() => {
  vi.clearAllMocks();
});

it.each([
  [{ email: "a@example.com", email_address: "b@example.com" }, "a@example.com"],
  [{ email_address: "b@example.com" }, "b@example.com"],
  [{ email: 123 }, null],
  [{ email_address: ["private"] }, null],
  [null, null],
])(
  "passes only string email claims to both tRPC handlers for %j",
  async (sessionClaims, email) => {
    mocks.auth.mockResolvedValue({ userId: "user", sessionClaims });

    const read = await GET(new Request("https://example.com/api/trpc/read"));
    const write = await POST(
      new Request("https://example.com/api/trpc/write", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );

    expect(read.status).toBe(200);
    expect(write.status).toBe(200);
    const context = { auth: { userId: "user", email } };
    expect(mocks.context.mock.calls).toEqual([[context], [context]]);
  },
);
