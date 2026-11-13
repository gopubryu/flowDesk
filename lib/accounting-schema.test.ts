import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const schema = readFileSync("prisma/schema.prisma", "utf8");
test("accounting schema uses scoped restrictive records, exact money and one reversal FK", () => {
  for (const name of ["GlAccount", "AccountingGrant", "JournalEntry", "JournalLine", "AccountingPeriod"]) {
    const model = schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`))?.[1];
    assert.ok(model, `${name} missing`);
    assert.match(model, /workspaceId\s+String/);
    assert.match(model, /workspace\s+Workspace\s+@relation\([^\n]+onDelete: Restrict/);
    assert.doesNotMatch(model, /Float/);
  }
  assert.match(schema, /reversesEntryId\s+String\?\s+@unique/);
  assert.match(schema, /debit\s+Decimal\s+@db.Decimal\(18, 0\)/);
  assert.match(schema, /credit\s+Decimal\s+@db.Decimal\(18, 0\)/);
  assert.match(schema, /vendor\s+Vendor\?\s+@relation\([^\n]+references: \[workspaceId, id\]/);
  assert.match(schema, /booksStartDate\s+DateTime\s+@default\("2027-01-01T00:00:00.000Z"\)\s+@db.Date/);
  assert.doesNotMatch(schema, /reversedByEntryId/);
});
