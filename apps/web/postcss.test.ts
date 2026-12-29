import { resolve } from "node:path";
import { parse } from "postcss";
import { preprocessCSS, resolveConfig } from "vite";
import { expect, it } from "vitest";

it("emits both WebKit and standard text-selection rules through the web PostCSS pipeline", async () => {
  const root = import.meta.dirname;
  const config = await resolveConfig(
    { root, configFile: false, envFile: false },
    "build",
  );
  const { code } = await preprocessCSS(
    '@import "tailwindcss/utilities" source(none); @source inline("select-none");',
    resolve(root, "src/app/selection.css"),
    config,
  );

  const declarations = new Map<string, string>();
  parse(code).walkDecls(({ prop, value }) => {
    declarations.set(prop, value);
  });

  expect(declarations.get("-webkit-user-select")).toBe("none");
  expect(declarations.get("user-select")).toBe("none");
});
