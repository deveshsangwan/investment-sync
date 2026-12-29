const childProcess = require("node:child_process");

const CONTAINER_NAME = "investment-sync-postgres";
const VOLUME_NAME = "investment-sync-postgres";
const IMAGE = "postgres:16-alpine";
// Apple container volumes include lost+found at the mount root; Postgres must use a subdirectory.
const PGDATA = "/var/lib/postgresql/mount/data";
const PGDATA_ENV = `PGDATA=${PGDATA}`;

function container(args, options = {}) {
  const result = childProcess.spawnSync("container", args, {
    stdio: options.quiet ? "pipe" : "inherit",
    encoding: "utf8",
    timeout: options.timeout,
  });

  if (!options.allowFailure && result.status !== 0) {
    process.exit(result.status ?? 1);
  }

  return result;
}

function exists() {
  const result = container(["inspect", CONTAINER_NAME], {
    quiet: true,
    allowFailure: true,
  });
  if (result.status !== 0) {
    return false;
  }
  const output = (result.stdout || "").trim();
  // Apple's container CLI returns exit 0 with "[]" when the name is missing.
  return output.length > 0 && output !== "[]";
}

function isRunning() {
  const result = container(["list", "-a", "--format", "json"], {
    quiet: true,
    allowFailure: true,
  });
  if (result.status !== 0) {
    return false;
  }
  try {
    const rows = JSON.parse(result.stdout || "[]");
    const row = rows.find(
      (entry) => entry.configuration?.id === CONTAINER_NAME,
    );
    return row?.status === "running" || row?.status?.state === "running";
  } catch {
    return false;
  }
}

function failIfNotRunning() {
  if (isRunning()) {
    return;
  }
  console.error(`Postgres container is not running: ${CONTAINER_NAME}`);
  console.error("Recent logs:");
  container(["logs", CONTAINER_NAME], { allowFailure: true });
  console.error(`Try: pnpm db:container:down && pnpm db:container:up`);
  process.exit(1);
}

async function waitForPostgres() {
  failIfNotRunning();

  // The image starts a socket-only server during initialization.
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const result = container(
      [
        "exec",
        CONTAINER_NAME,
        "pg_isready",
        "--host",
        "127.0.0.1",
        "--username",
        "investment_sync",
        "--dbname",
        "postgres",
        "--timeout",
        "1",
      ],
      { quiet: true, allowFailure: true, timeout: 3000 },
    );
    if (result.status === 0) return;

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  throw new Error(
    `Timed out waiting for Postgres. Check pnpm db:container:logs`,
  );
}

async function up() {
  container(["system", "start"]);

  container(["volume", "create", VOLUME_NAME], {
    quiet: true,
    allowFailure: true,
  });

  if (exists()) {
    container(["start", CONTAINER_NAME]);
    await waitForPostgres();
    console.log(`Postgres container started: ${CONTAINER_NAME}`);
    return;
  }

  container([
    "run",
    "--detach",
    "--name",
    CONTAINER_NAME,
    "--publish",
    "54329:5432",
    "--env",
    "POSTGRES_USER=investment_sync",
    "--env",
    "POSTGRES_PASSWORD=investment_sync",
    "--env",
    "POSTGRES_DB=investment_sync_dev",
    "--env",
    PGDATA_ENV,
    "--volume",
    `${VOLUME_NAME}:/var/lib/postgresql/mount`,
    IMAGE,
  ]);

  await waitForPostgres();

  console.log(
    "DATABASE_URL=postgresql://investment_sync:investment_sync@localhost:54329/investment_sync_dev",
  );
}

function down() {
  container(["stop", CONTAINER_NAME], { allowFailure: true });
  container(["rm", CONTAINER_NAME], { allowFailure: true });
}

function logs() {
  container(["logs", CONTAINER_NAME]);
}

async function prepareTestDatabase() {
  await waitForPostgres();

  const existsResult = container(
    [
      "exec",
      CONTAINER_NAME,
      "psql",
      "--username",
      "investment_sync",
      "--dbname",
      "postgres",
      "--tuples-only",
      "--no-align",
      "--command",
      "select 1 from pg_database where datname = 'investment_sync_test'",
    ],
    { quiet: true },
  );

  if ((existsResult.stdout || "").trim() !== "1") {
    container([
      "exec",
      CONTAINER_NAME,
      "createdb",
      "--username",
      "investment_sync",
      "investment_sync_test",
    ]);
  }

  console.log("Local integration-test database is ready");
}

async function main(command) {
  if (command === "up") return up();
  if (command === "down") return down();
  if (command === "logs") return logs();
  if (command === "prepare-test") return prepareTestDatabase();

  throw new Error(
    "Usage: node scripts/local-postgres-container.cjs <up|prepare-test|down|logs>",
  );
}

if (require.main === module) {
  main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { main };
