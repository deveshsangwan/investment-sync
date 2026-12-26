import { randomUUID } from "node:crypto";
import { users, type Database } from "@investment-sync/db";
import { beforeEach, describe, expect, it } from "vitest";
import { appRouter } from "../root";
import {
  contextFor,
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

  it("keeps an existing profile email when provisioning without an email claim", async () => {
    const clerkUserId = randomUUID();
    const email = "existing@example.com";
    await db.insert(users).values({ clerkUserId, email });
    const ctx = contextFor(db, { clerkUserId });
    ctx.auth = { userId: clerkUserId };

    await expect(appRouter.createCaller(ctx).auth.me()).resolves.toMatchObject({
      user: { clerkUserId, email },
    });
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
