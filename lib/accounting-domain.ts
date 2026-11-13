export class AccountingError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

export function parseKrw(value: unknown): string {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)) throw new AccountingError("Invalid amount");
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^(0|[1-9][0-9]{0,17})$/.test(text)) throw new AccountingError("Invalid amount");
  return text;
}

export function assertPostingAllowed(role: string, grant: { canPost: boolean; canClose: boolean } | null) {
  if (!["ADMIN", "OPERATOR"].includes(role) || !grant?.canPost) throw new AccountingError("Forbidden", 403);
}

export type ParsedJournal = ReturnType<typeof parseJournal>;
export function validateEntry(entry: ParsedJournal, context: {
  workspaceId: string; booksStartDate: Date; now: Date; closed: boolean; posting: boolean;
  accounts: { id: string; workspaceId: string; active: boolean; partnerRequired: boolean }[];
  vendors: { id: string; workspaceId: string }[];
}) {
  if (entry.entryDate < context.booksStartDate) throw new AccountingError("Entry date precedes booksStartDate");
  if (context.posting && context.closed) throw new AccountingError("Accounting period is closed", 409);
  if (context.posting && entry.entryDate.toISOString().slice(0, 10) > context.now.toISOString().slice(0, 10)) throw new AccountingError("Future posting is not allowed");
  for (const line of entry.lines) {
    const account = context.accounts.find(a => a.id === line.accountId && a.workspaceId === context.workspaceId && a.active);
    if (!account) throw new AccountingError("Unknown or inactive account");
    if (account.partnerRequired && !line.vendorId) throw new AccountingError("Vendor is required for this account");
    if (line.vendorId && !context.vendors.some(v => v.id === line.vendorId && v.workspaceId === context.workspaceId)) throw new AccountingError("Unknown vendor");
  }
}

export function assertJournalTransition(status: "draft" | "posted", action: "update" | "post" | "reverse", hasReversal: boolean) {
  if (action === "reverse" ? status !== "posted" || hasReversal : status !== "draft") throw new AccountingError("Journal transition is not allowed", 409);
}

export function reverseLines(lines: ParsedJournal["lines"]): ParsedJournal["lines"] {
  return lines.map(line => ({ ...line, debit: line.credit, credit: line.debit }));
}

export function parseAccount(value: unknown) {
  const body = object(value);
  for (const key of Object.keys(body)) if (!["workspaceId", "code", "name", "class", "normalBalance", "vatType", "partnerRequired", "active"].includes(key)) throw new AccountingError(`Unsupported field: ${key}`);
  const classification = text(body.class, "class");
  const normalBalance = text(body.normalBalance, "normalBalance");
  const vatType = body.vatType ?? "none";
  if (!["asset", "liability", "equity", "revenue", "expense"].includes(classification) || !["debit", "credit"].includes(normalBalance) || typeof vatType !== "string" || !["none", "input", "output", "import_vat"].includes(vatType)) throw new AccountingError("Invalid account classification");
  if (body.partnerRequired !== undefined && typeof body.partnerRequired !== "boolean" || body.active !== undefined && typeof body.active !== "boolean") throw new AccountingError("Invalid account boolean");
  const code = text(body.code, "code").toUpperCase();
  if (!/^[A-Z0-9_-]{1,40}$/.test(code)) throw new AccountingError("Invalid account code");
  return { code, name: text(body.name, "name"), class: classification, normalBalance, vatType, partnerRequired: body.partnerRequired === true, active: body.active !== false };
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AccountingError("Invalid object");
  return value as Record<string, unknown>;
}
export function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) throw new AccountingError(`Invalid ${field}`);
  return value.trim();
}
export function dateOnly(value: unknown): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AccountingError("Invalid date");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new AccountingError("Invalid date");
  return date;
}
export function parseJournal(value: unknown) {
  const body = object(value);
  for (const key of Object.keys(body)) if (!["workspaceId", "entryDate", "memo", "lines"].includes(key)) throw new AccountingError(`Unsupported field: ${key}`);
  if (!Array.isArray(body.lines) || body.lines.length < 2 || body.lines.length > 500) throw new AccountingError("At least two lines required (maximum 500)");
  const lines = body.lines.map(value => {
    const line = object(value);
    for (const key of Object.keys(line)) if (!["accountId", "vendorId", "debit", "credit"].includes(key)) throw new AccountingError(`Unsupported line field: ${key}`);
    const debit = parseKrw(line.debit), credit = parseKrw(line.credit);
    if ((debit === "0") === (credit === "0")) throw new AccountingError("Each line requires exactly one positive debit or credit");
    return { accountId: text(line.accountId, "accountId"), vendorId: line.vendorId == null ? null : text(line.vendorId, "vendorId"), debit, credit };
  });
  if (lines.reduce((sum, l) => sum + BigInt(l.debit) - BigInt(l.credit), BigInt(0)) !== BigInt(0)) throw new AccountingError("Debit and credit totals must match");
  return { entryDate: dateOnly(body.entryDate), memo: body.memo == null ? null : text(body.memo, "memo"), lines };
}
