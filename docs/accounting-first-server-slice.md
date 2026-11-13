# Accounting first server slice

## Boundary

Manual journals only. This is a provisional server/API boundary, not an accounting UI, deployment approval, or tax/legal recommendation. `/finance` is unchanged.

- Additive migration: `20261113090000_accounting_manual_journals`.
- Existing and new workspaces receive fiscal start `1/1` and books start `2027-01-01`; these are defaults, not universal product invariants. This slice does not expose settings mutation.
- Tables: `GlAccount`, `AccountingGrant`, `JournalEntry`, `JournalLine`, `AccountingPeriod`. Every row has `workspaceId`. Accounting workspace relations are restrictive, never cascading. Only the entry-to-lines relation cascades on deletion.
- Lines use `Decimal(18,0)`. Composite tenant FKs protect entry/account/vendor/reversal references; `vendorId` references actual `Vendor.id`, never its display code.
- `reversesEntryId` is unique. Original entries remain posted and byte-identical. `reversedBy` is derived by the relation query, not another stored FK.
- POST and CLOSE grants are separate booleans. There is no grant management or period close/reopen API in this slice. Tests seed grants/closed periods only in ephemeral PostgreSQL.

## API contract

Workspace selection uses the existing `requireResolvedWorkspace` session/membership guard. Missing/expired session: `401 {error:"Unauthorized"}`; unauthorized role/workspace/grant: `403 {error:"Forbidden"}`. A foreign ID with an authorized own-workspace selector returns `404 {error:"Not found"}`.

| Path | Methods | Permission |
|---|---|---|
| `/api/gl-accounts` | GET, POST | Read: all active members; write: ADMIN/OPERATOR |
| `/api/gl-accounts/[id]` | GET, PATCH | Same |
| `/api/journal-entries` | GET, POST | Read: all active members; draft write: ADMIN/OPERATOR |
| `/api/journal-entries/[id]` | GET, PATCH | Same; posted PATCH is 409 |
| `/api/journal-entries/[id]/post` | POST | ADMIN/OPERATOR **and** explicit `canPost` |
| `/api/journal-entries/[id]/reverse` | POST | Same; requires open reversal date |

Writes take `workspaceId` in the JSON body; reads use the query parameter. Existing single-workspace resolution remains supported. No DELETE route exists. PATCH replaces the complete editable account/draft payload, not a sparse patch. Server-controlled status/source/reversal/line workspace fields are rejected on draft input. Post takes the workspace selector; reverse additionally takes `entryDate` and optional `memo`.

Account fields: `code`, `name`, `class` (`asset/liability/equity/revenue/expense`), `normalBalance` (`debit/credit`), optional `vatType` (`none/input/output/import_vat`), `partnerRequired`, `active`. Codes are trimmed/uppercased. `systemSeed` cannot be client supplied.

Draft fields: `entryDate` (strict YYYY-MM-DD), optional `memo`, `lines` (2..500). Each line has `accountId`, optional `vendorId`, `debit`, `credit`. Amounts accept canonical nonnegative integer strings up to 18 digits or safe integer JSON numbers, never fractional/unsafe numeric values. API money responses are strings. Totals use exact BigInt arithmetic and must balance; exactly one side per line must be positive.

Create/update/post/reverse validate active accounts and same-workspace vendors, required partner, and books start. Drafts may be future/closed-period dated. Posting refuses future dates (400) and closed periods (409). Reversal uses the same posting validation on the new date. Posting revalidates references rather than trusting the original draft.

Every mutation uses a Serializable Prisma transaction, retries P2034 at most three total attempts, and rechecks active membership and posting grants inside the transaction. Exhausted serialization conflicts and duplicate reversals/codes map to 409. Accounting audit rows are appended in the same transaction and fail closed; no best-effort audit helper is used. Audit metadata is server-derived and excludes full document/PII snapshots.

## Verification evidence and limits

Local RED → GREEN commands were executed incrementally for amount parsing, journal shape/balance, independent grants, date/reference/period validation, reversal amount swapping, account validation, journal state transitions, bounded retries, schema contracts, route contracts, and the CI runner regression. Commands: `npx tsx --test lib/accounting-domain.test.ts`, `...accounting-retry.test.ts`, `...accounting-schema.test.ts`, `...accounting-routes.test.ts`. Initial absent modules/exports were followed by implementation and passing focused runs; the amount parser also had an explicit unimplemented-parser failing assertion. These are unit/source-contract evidence, **not PostgreSQL runtime RED evidence**.

The DB-missing negative command `CI_EXPECT_INTEGRATION=1 TEST_DATABASE_URL= DATABASE_URL= npx tsx --test --test-reporter=tap lib/runtime-api.integration.ts` returned exit 1: pass=0, fail=1, skipped=50, tests=51. This verifies the fail-closed registration/skip guard, not runtime behavior. No local PostgreSQL was installed or contacted.

Eight accounting runtime scenarios are registered in the existing serial integration runner: GL roles/isolation; posting grants; amounts/dates/line validation; foreign IDs/references; posted immutability/audit; reversal uniqueness/concurrency/readback; posting concurrency; closed-period posting/reversal. CI minimum increases from 43 to 51, with zero skips still mandatory and pipefail retained. A real passing run must execute all 51 scenarios, not merely satisfy source contracts.

A pre-existing base CI failure was inspected via the GitHub API: run `42844476227` failed before migrations at Playwright installation (`Playwright does not support chromium on ubuntu26.04-x64`). The workflow now pins `ubuntu-24.04`, without removing any browser/DB guard. A focused regression was observed failing before the pin and passing afterward.

Local `prisma validate`, `prisma generate`, full unit suite, `tsc --noEmit`, `npm run build`, and `git diff --check` are required before publishing. Existing non-accounting build warnings are not suppressed. The actual pushed-SHA CI result must be read separately; this document intentionally does not predeclare future CI success.

## Explicit exclusions and side effects

No evidence, opening balances, reconciliation, onboarding, GL/report UI, automatic posting, inventory costing, FinanceRecord conversion, production access/migration/deployment, or environment-file changes. Only GitHub Actions' loopback allowlisted `flowdesk_test` PostgreSQL is permitted for runtime writes/migration/fixture cleanup. Product APIs do not physically delete entries; isolated fixture teardown removes only its own temporary records. Independent review and owner approval remain separate from CI execution.
