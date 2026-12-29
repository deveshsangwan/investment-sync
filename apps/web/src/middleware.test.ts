import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { expect, it } from "vitest";
import { config } from "./middleware";

it.each(["AAPL", "BRK.B"])("runs auth middleware for %s holdings", (symbol) => {
  const key = JSON.stringify([
    "broker",
    JSON.stringify(["us_stock", symbol]),
    "statement",
  ]);
  const url = `/dashboard/holdings/${encodeURIComponent(key)}`;

  expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
});

it.each(["/_next/static/app.js", "/favicon.ico"])(
  "skips static files at %s",
  (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
  },
);
