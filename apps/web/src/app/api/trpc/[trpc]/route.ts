import { appRouter, createApiContext } from "@investment-sync/api";
import { auth } from "@clerk/nextjs/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";

async function handler(request: Request) {
  const session = await auth();
  const email =
    session.sessionClaims?.email ?? session.sessionClaims?.email_address;

  return fetchRequestHandler({
    endpoint: "/api/trpc",
    req: request,
    router: appRouter,
    createContext: () =>
      createApiContext({
        auth: {
          userId: session.userId,
          email: typeof email === "string" ? email : null,
        },
      }),
  });
}

export { handler as GET, handler as POST };
