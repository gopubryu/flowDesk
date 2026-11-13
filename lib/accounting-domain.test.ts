import assert from "node:assert/strict";
import test from "node:test";
import { parseKrw, parseJournal, assertPostingAllowed, validateEntry, reverseLines, parseAccount, assertJournalTransition } from "./accounting-domain";

test("KRW accepts exact integer strings and safe integer numbers only", () => {
  assert.equal(parseKrw("999999999999999999"), "999999999999999999");
  assert.equal(parseKrw(12), "12");
  for (const value of [9007199254740992, 1.1, -1, "1.1", "1e3", "1,000", "", null, true, "1000000000000000000"]) {
    assert.throws(() => parseKrw(value), /amount/);
  }
});

test("posting needs an explicit independent grant even for ADMIN, never VIEWER or CLOSE alone", () => {
  for (const role of ["ADMIN", "OPERATOR"]) {
    assert.doesNotThrow(() => assertPostingAllowed(role, { canPost: true, canClose: false }));
    assert.throws(() => assertPostingAllowed(role, null), { status: 403 });
    assert.throws(() => assertPostingAllowed(role, { canPost: false, canClose: true }), { status: 403 });
  }
  assert.throws(() => assertPostingAllowed("VIEWER", { canPost: true, canClose: true }), { status: 403 });
});

test("entry validation scopes active accounts/vendors and enforces books date and posting period", () => {
  const entry = parseJournal(journal);
  const context = { workspaceId: "ws", booksStartDate: new Date("2026-01-01"), now: new Date("2026-03-01"), closed: false, posting: false,
    accounts: [{ id: "cash", workspaceId: "ws", active: true, partnerRequired: false }, { id: "equity", workspaceId: "ws", active: true, partnerRequired: false }], vendors: [] as { id: string; workspaceId: string }[] };
  assert.doesNotThrow(() => validateEntry(entry, context));
  assert.throws(() => validateEntry(entry, { ...context, booksStartDate: new Date("2026-03-01") }), { status: 400 });
  assert.doesNotThrow(() => validateEntry(entry, { ...context, closed: true }));
  assert.throws(() => validateEntry(entry, { ...context, posting: true, closed: true }), { status: 409 });
  assert.throws(() => validateEntry(entry, { ...context, posting: true, now: new Date("2026-01-01") }), { status: 400 });
  for (const account of [{ ...context.accounts[0], active: false }, { ...context.accounts[0], workspaceId: "other" }, { ...context.accounts[0], partnerRequired: true }]) assert.throws(() => validateEntry(entry, { ...context, accounts: [account, context.accounts[1]] }), { status: 400 });
  assert.throws(() => validateEntry(entry, { ...context, accounts: [] }), { status: 400 });
  const withVendor = { ...entry, lines: [{ ...entry.lines[0], vendorId: "v" }, entry.lines[1]] };
  assert.throws(() => validateEntry(withVendor, { ...context, vendors: [{ id: "v", workspaceId: "other" }] }), { status: 400 });
  assert.doesNotThrow(() => validateEntry(withVendor, { ...context, vendors: [{ id: "v", workspaceId: "ws" }] }));
});

test("reversal swaps exact debit/credit amounts without mutating the original lines", () => {
  const lines = parseJournal(journal).lines;
  const before = structuredClone(lines);
  const reversed = reverseLines(lines);
  assert.equal(reversed[0].credit, lines[0].debit);
  assert.equal(reversed[0].debit, "0");
  assert.deepEqual(reverseLines(reversed), lines);
  assert.deepEqual(lines, before);
});

test("GL accounts normalize code and validate classification, normal balance, VAT and booleans", () => {
  const account = { code: " cash ", name: "Cash", class: "asset", normalBalance: "debit", vatType: "none", partnerRequired: false, active: true };
  assert.equal(parseAccount(account).code, "CASH");
  for (const bad of [{ class: "unknown" }, { normalBalance: "foo" }, { vatType: "foo" }, { active: "false" }, { partnerRequired: 1 }, { name: "" }, { systemSeed: true }]) assert.throws(() => parseAccount({ ...account, ...bad }), { status: 400 });
});

test("posted entries are immutable and only posted entries can be reversed once", () => {
  assert.doesNotThrow(() => assertJournalTransition("draft", "update", false));
  assert.doesNotThrow(() => assertJournalTransition("draft", "post", false));
  assert.doesNotThrow(() => assertJournalTransition("posted", "reverse", false));
  for (const action of ["post", "update"] as const) assert.throws(() => assertJournalTransition("posted", action, false), { status: 409 });
  assert.throws(() => assertJournalTransition("draft", "reverse", false), { status: 409 });
  assert.throws(() => assertJournalTransition("posted", "reverse", true), { status: 409 });
});

export const journal = {
  entryDate: "2026-02-01", memo: "manual",
  lines: [{ accountId: "cash", debit: "999999999999999999", credit: "0" }, { accountId: "equity", debit: "0", credit: "999999999999999999" }],
};
test("balanced journals preserve exact amounts and require at least two nonzero XOR lines", () => {
  assert.equal(parseJournal(journal).lines[0].debit, "999999999999999999");
  for (const lines of [[], journal.lines.slice(0, 1), [{ accountId: "a", debit: "1", credit: "1" }, journal.lines[1]], [{ accountId: "a", debit: "0", credit: "0" }, journal.lines[1]], [journal.lines[0], { accountId: "b", debit: "0", credit: "1" }]]) {
    assert.throws(() => parseJournal({ ...journal, lines }));
  }
  for (const body of [{ ...journal, status: "posted" }, { ...journal, source: "opening" }, { ...journal, entryDate: "2026-02-30" }, { ...journal, lines: [{ ...journal.lines[0], workspaceId: "foreign" }, journal.lines[1]] }]) assert.throws(() => parseJournal(body));
});
