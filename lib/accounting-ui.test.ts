import test from "node:test";
import assert from "node:assert/strict";
import { accountingAccess, accountingMessage, journalPreview } from "./accounting-ui";

test("accounting UI denies unknown/VIEWER and never infers POST from ADMIN", () => {
  assert.equal(accountingAccess(null).write, false);
  for (const role of ["ADMIN", "OPERATOR", "VIEWER"]) {
    const access = accountingAccess({ role, canPost: false });
    assert.equal(access.post, false);
    assert.ok(access.postReason);
    assert.equal(access.write, role !== "VIEWER");
  }
  assert.equal(accountingAccess({ role: "ADMIN", canPost: true }).post, true);
  assert.equal(accountingAccess({ role: "VIEWER", canPost: true }).post, false);
});
test("preview uses exact KRW integers and rejects unbalanced, one-line, XOR and malformed amounts", () => {
  assert.deepEqual(journalPreview([{debit:"999999999999999999",credit:"0"},{debit:"0",credit:"999999999999999999"}]), {debit:"999999999999999999",credit:"999999999999999999",valid:true});
  for (const rows of [[{debit:"1",credit:"0"}], [{debit:"1.1",credit:"0"},{debit:"0",credit:"1"}], [{debit:"2",credit:"1"},{debit:"0",credit:"1"}], [{debit:"2",credit:"0"},{debit:"0",credit:"1"}]]) assert.equal(journalPreview(rows).valid, false);
});
test("accounting errors preserve status and translate closed/start/future/permission conflicts", () => {
  for (const [message, status, expected] of [["Forbidden",403,"권한"],["Accounting period is closed",409,"마감"],["Entry date precedes booksStartDate",400,"개시일"],["Future posting is not allowed",400,"미래"],["Journal transition is not allowed",409,"확정"]] as const) {
    const error = Object.assign(new Error(message), { status });
    assert.ok(accountingMessage(error).includes(expected));
    assert.ok(accountingMessage(error).includes(String(status)));
  }
});
