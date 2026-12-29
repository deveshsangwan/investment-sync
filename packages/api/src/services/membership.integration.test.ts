import { randomUUID } from "node:crypto";
import { users, type Database } from "@investment-sync/db";
import { beforeEach, describe, expect, it } from "vitest";
import { appRouter } from "../root";
import {
  contextFor,
  createFixture,
  holdingRow,
  requireTestDatabaseUrlInCi,
  resetDatabase,
  testDatabase,
  testDatabaseUrl,
} from "./import-test-support";
import { ensureMembership } from "./membership";

requireTestDatabaseUrlInCi();

const describeDb = testDatabaseUrl ? describe : describe.skip;

describeDb("membership provisioning", () => {
  const db = testDatabase() as Database;

  beforeEach(async () => {
    await resetDatabase(db);
  });

  it("provisions a first-time owner when the email claim is absent", async () => {
    const clerkUserId = randomUUID();
    const ctx = contextFor(db, { clerkUserId });
    ctx.auth = { userId: clerkUserId };

    await expect(appRouter.createCaller(ctx).auth.me()).resolves.toMatchObject({
      user: { clerkUserId, email: null, householdName: "My Portfolio" },
      permissions: { canUpload: true, canManageHousehold: true },
    });
  });

  it.each([undefined, null])(
    "keeps the stored email for an absent claim (%s)",
    async (claim) => {
      const clerkUserId = randomUUID();
      const email = "existing@example.com";
      await db.insert(users).values({ clerkUserId, email });
      const ctx = contextFor(db, { clerkUserId });
      ctx.auth = { userId: clerkUserId, email: claim };

      await expect(
        appRouter.createCaller(ctx).auth.me(),
      ).resolves.toMatchObject({
        user: { clerkUserId, email },
      });
    },
  );

  it("lets a provisioned owner commit the requested import", async () => {
    const fixture = await createFixture(db, [holdingRow()]);
    const caller = appRouter.createCaller(contextFor(db, fixture));
    await expect(
      caller.imports.commit({ importBatchId: fixture.batchId }),
    ).resolves.toMatchObject({ committed: 1 });
  });

  it("rejects a missing user before caching the membership lookup", async () => {
    const ctx = contextFor(db, { clerkUserId: randomUUID() });
    ctx.auth.userId = null;

    await expect(ensureMembership(ctx)).rejects.toThrow(
      "Missing Clerk user id",
    );
    expect(ctx.cache.has("membership")).toBe(false);
  });

  it("propagates unrelated membership failures without remapping them to conflicts", async () => {
    const ctx = contextFor(db, { clerkUserId: randomUUID() });
    const cause = new Error("connection lost");
    ctx.cache.set("membership", Promise.reject(cause));

    await expect(appRouter.createCaller(ctx).auth.me()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      cause,
    });
  });
});
