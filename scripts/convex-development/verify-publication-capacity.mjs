import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createDevelopmentRunner } from "./development-cli.mjs";

const { deployment, run } = await createDevelopmentRunner({
  maxBuffer: 8 * 1024 * 1024,
  forwardStderr: true,
});
console.log(`target: dev (${deployment}); generated publication fixtures only`);
const runId = `fake-capacity-${Date.now()}`;
const receipts = [];

for (let index = 0; index <= 4; index++) {
  const prepared = await run("testing/publicationCapacity:prepare", {
    runId,
    index,
  });
  if (index === 4) {
    assert.equal(prepared.rows, 1348);
    assert.ok(prepared.bytes >= 672180);
    assert.ok(
      receipts.reduce((total, receipt) => total + receipt.rows, 0) >= 2734,
    );
  }
  const started = performance.now();
  const pending = await run("testing/publicationCapacity:execute", {
    batchId: prepared.batchId,
  });
  assert.equal(pending.status, "publishing");
  const deadline = Date.now() + 15 * 60 * 1000;
  let inspection;
  for (;;) {
    inspection = await run("testing/publicationCapacity:inspect", {
      batchId: prepared.batchId,
    });
    if (inspection.batchStatus === "committed") break;
    assert.equal(
      inspection.batchStatus,
      "publishing",
      inspection.errorMessage ?? "Publication stopped",
    );
    assert.ok(
      Date.now() < deadline,
      "Publication did not finish before its lease expired",
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const result = await run("testing/publicationCapacity:execute", {
    batchId: prepared.batchId,
  });
  assert.equal(result.status, "committed");
  assert.equal(result.versionId, pending.versionId);
  assert.equal(inspection.factsForBatch, prepared.rows);
  const receipt = {
    runId,
    deployment,
    index,
    ...prepared,
    ...result,
    ...inspection,
    elapsedMs: performance.now() - started,
  };
  receipts.push(receipt);
  console.log(JSON.stringify(receipt));
  await writeFile(
    "/tmp/phase4-staged-capacity-receipts.json",
    JSON.stringify(receipts, null, 2),
  );
}
console.log(
  "Staged publication completed; inspect cloud userExecutionTime, portfolio.stage.metrics and portfolio.finalize.metrics against the 50% gate, plus portfolio.builder.metrics for bounded Node reduction.",
);
