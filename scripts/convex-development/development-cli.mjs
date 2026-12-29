import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function createDevelopmentRunner({
  maxBuffer,
  identity,
  forwardStderr = false,
}) {
  const selection = await readFile("packages/backend/.env.local", "utf8");
  const deployment = selection.match(
    /^CONVEX_DEPLOYMENT=dev:([a-z0-9-]+)/m,
  )?.[1];

  if (!deployment) {
    throw new Error("Explicit personal development deployment required");
  }

  async function run(name, args, authenticated = true) {
    const { stdout, stderr } = await exec(
      "pnpm",
      [
        "--filter",
        "@investment-sync/backend",
        "exec",
        "convex",
        "run",
        name,
        JSON.stringify(args),
        "--deployment",
        deployment,
        ...(authenticated && identity
          ? ["--identity", JSON.stringify(identity)]
          : []),
      ],
      { maxBuffer },
    );

    if (forwardStderr && stderr) process.stderr.write(stderr);

    return JSON.parse(stdout);
  }

  return { deployment, run };
}
