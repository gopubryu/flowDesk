import assert from "node:assert/strict";
import test from "node:test";
import { retryAccountingTransaction } from "./accounting-retry";
test("serializable conflicts retry at most three times; other failures propagate", async () => {
  let attempts = 0;
  assert.equal(await retryAccountingTransaction(async () => { if (++attempts < 3) throw { code: "P2034" }; return "ok"; }), "ok");
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(retryAccountingTransaction(async () => { attempts++; throw { code: "P2034" }; }));
  assert.equal(attempts, 3);
  attempts = 0;
  const error = new Error("audit failed");
  await assert.rejects(retryAccountingTransaction(async () => { attempts++; throw error; }), error);
  assert.equal(attempts, 1);
});
