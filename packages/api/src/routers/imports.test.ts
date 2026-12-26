import { afterEach, describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import * as imports from "../services/import-service";
import type { ApiContext } from "../context";
import type { MembershipContext } from "../services/membership";
import { appRouter } from "../root";

function callerWithRole(role: string) {
  const membership: MembershipContext = {
    userId: "clerk_user",
    appUserId: "00000000-0000-0000-0000-000000000001",
    householdId: "00000000-0000-0000-0000-000000000002",
    role,
  };

  const ctx = {
    auth: { userId: "clerk_user", email: null },
    // ensureMembership returns the cached entry, so no database is touched
    // before the role guard runs.
    cache: new Map<string, Promise<unknown>>([
      ["membership", Promise.resolve(membership)],
    ]),
    db: {} as ApiContext["db"],
    supabase: {} as ApiContext["supabase"],
  } satisfies ApiContext;

  return { caller: appRouter.createCaller(ctx), membership };
}

describe("imports.commit role guard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects non-owner members with FORBIDDEN", async () => {
    const { caller } = callerWithRole("viewer");
    const commit = vi.spyOn(imports, "commitImport");

    await expect(
      caller.imports.commit({
        importBatchId: "00000000-0000-0000-0000-000000000003",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(commit).not.toHaveBeenCalled();
  });

  it("passes the owner and requested batch to the commit service", async () => {
    const { caller, membership } = callerWithRole("owner");
    const importBatchId = "00000000-0000-0000-0000-000000000003";
    const commit = vi
      .spyOn(imports, "commitImport")
      .mockReturnValue(Effect.succeed({ committed: 7 }));

    await expect(caller.imports.commit({ importBatchId })).resolves.toEqual({
      committed: 7,
    });
    expect(commit).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith(
      expect.objectContaining({ membership }),
      membership,
      importBatchId,
    );
  });
});
