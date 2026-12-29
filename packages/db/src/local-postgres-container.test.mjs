import childProcess from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import cli from "../../../scripts/local-postgres-container.cjs";

const name = "investment-sync-postgres";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((status) => {
    throw new Error(`Exited with ${status}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function simulateContainer({
  probes,
  exists = false,
  containerExists = false,
  sqlStatus = 0,
}) {
  const calls = [];
  vi.spyOn(childProcess, "spawnSync").mockImplementation(
    (executable, args, options) => {
      expect(executable).toBe("container");
      if (args[0] === "list") {
        return {
          status: 0,
          stdout: JSON.stringify([
            { configuration: { id: name }, status: "running" },
          ]),
        };
      }
      const command = args[0] === "exec" ? args[2] : args[0];
      calls.push(command);
      if (command === "pg_isready") {
        expect(args).toContain("127.0.0.1");
        expect(args[1]).toBe(name);
        expect(options.timeout).toBeGreaterThan(0);
        expect(options.stdio).toBe("pipe");
        return { status: probes.shift() ?? 2 };
      }
      if (command === "psql")
        return { status: sqlStatus, stdout: exists ? "1\n" : "" };
      if (command === "inspect")
        return { status: 0, stdout: containerExists ? "[{}]" : "[]" };
      return { status: 0 };
    },
  );
  return calls;
}

it.each([
  ["run", false, "DATABASE_URL="],
  ["start", true, "Postgres container started"],
])(
  "waits for TCP connections before announcing success after %s",
  async (command, containerExists, message) => {
    const calls = simulateContainer({ probes: [2, 0], containerExists });
    const started = cli.main("up");
    expect(console.log).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await started;
    expect(calls.slice(-3)).toEqual([command, "pg_isready", "pg_isready"]);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining(message));
  },
);

it("waits through startup and rejection before querying or creating the test database", async () => {
  const calls = simulateContainer({ probes: [2, 1, 0] });
  const prepared = cli.main("prepare-test");
  expect(calls).toEqual(["pg_isready"]);
  await vi.runAllTimersAsync();
  await prepared;
  expect(calls).toEqual([
    "pg_isready",
    "pg_isready",
    "pg_isready",
    "psql",
    "createdb",
  ]);
});

it("does not recreate an existing test database", async () => {
  const calls = simulateContainer({ probes: [0], exists: true });
  await cli.main("prepare-test");
  expect(calls).toEqual(["pg_isready", "psql"]);
});

it("gives up on a stalled server without running SQL", async () => {
  const calls = simulateContainer({ probes: [] });
  const failed = expect(cli.main("prepare-test")).rejects.toThrow(/timed out/i);
  await vi.advanceTimersByTimeAsync(60000);
  await failed;
  expect(calls.length).toBeGreaterThan(1);
  expect(new Set(calls)).toEqual(new Set(["pg_isready"]));
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves a failed SQL command's status without creating a database", async () => {
  const calls = simulateContainer({ probes: [0], sqlStatus: 7 });
  await expect(cli.main("prepare-test")).rejects.toThrow("Exited with 7");
  expect(calls).toEqual(["pg_isready", "psql"]);
});

it("continues cleanup on failure but propagates a failed logs command", async () => {
  const spawn = vi
    .spyOn(childProcess, "spawnSync")
    .mockReturnValue({ status: 4 });
  await cli.main("down");
  await expect(cli.main("logs")).rejects.toThrow("Exited with 4");
  expect(spawn.mock.calls.map(([cmd, args]) => [cmd, ...args])).toEqual([
    ["container", "stop", name],
    ["container", "rm", name],
    ["container", "logs", name],
  ]);
});
