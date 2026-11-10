# 2026-11-06 FlowDesk 회계 1단계 구현 명세 (docs-only)

- 상태: 구현 승인 대기. 이 커밋은 문서만 변경한다. schema.prisma, migration, 애플리케이션 코드, DB, Production 무변경.
- 조사 HEAD: `feat/auth-workspace` @ `d5d7867` (`C:/Users/dante/flowDesk-auth`).
- 기획 원문: [2026-10-31 회계 모듈 기획안](./2026-10-31-accounting-module-plan.md) (2026-11-06 병합 절 우선).
- Partner 모델은 없다. 거래처는 `Vendor`. 안정 식별자는 `Vendor.id` (`@id @default(cuid())`). `code`는 `@@unique([workspaceId, code])`이며 UI 표시·검색용이다.

한국 세무·회계 법 해석은 단정하지 않는다. [세무사 확인]으로 표시한다.

---

## 1. 조사 사실 (코드)

### 1.1 Workspace / User / role

- `Workspace`: `id`, `name`, timestamps. 사업연도·개시일·과세유형 필드 없음.
- `User`: Better Auth 스타일 `id`, `email` unique, `name`.
- `WorkspaceMember`: `workspaceId+userId` unique, `role WorkspaceRole` = `ADMIN | OPERATOR | VIEWER`, `isActive`.
- 회계 전용 권한 컬럼/테이블 없음. ADMIN이 시스템 관리와 업무 쓰기를 함께 갖는다.
- 인가: `lib/workspace-auth.ts` — `UnauthorizedError` 401, `ForbiddenError` 403(멤버십 없음·역할 불일치 동일 응답으로 probing 방지), `BadRequestError` 400. `requireResolvedWorkspace`.
- 교차 workspace: 타 workspaceId는 403, 데이터 불변. VIEWER 쓰기 403. OPERATOR 업무 write, DELETE는 대체로 ADMIN.

### 1.2 Vendor / Item / 재고 / Finance / Audit

- `Vendor`: `id` cuid PK, `workspaceId`, `code`, `name`, `codeType`, `bizRegNo?`. 도착 인수 플래그 없음.
- `Item`: 단가 Float `@default(0)`. 수량 `minStock` Float.
- `StockMovement`: 수량 `qty` Float만. 단가·금액 없음. append-only(DELETE route 없음). `relatedType`/`relatedId`.
- `StockBalance`: `(workspaceId, warehouseCode, itemCode)` unique, `qty`만.
- `FinanceRecord`: 자유 문자열 `client`, `amount` Float 부호, 카테고리 sales/expense/subscription. 원장 FK 없음. 메뉴 `/finance` "매출·재무".
- `AuditLog`: workspace 격리, `actorUserId`, `action`, `resourceType`, `resourceId/Code`, `before`/`after` Json, `reason`, `requestId`, `ip`, `userAgent`. 인덱스 `(workspaceId, createdAt)`, `(resourceType, resourceId)`, `(action, createdAt)`. 실제 호출은 품목 수정 중심(`lib/audit-log.ts` + items route).
- 범용 `Attachment` 모델 없음. 구매요청 첨부는 문서 JSON/클라이언트 상태.

### 1.3 API · 트랜잭션 · 금액

- 재고·구매 삭제/입고 연쇄: `serializableInventoryTransaction` (`Prisma.TransactionIsolationLevel.Serializable`, `lib/inventory-server.ts`).
- 견적만 서버 재계산 (`lib/quotation-domain.ts`). 구매·발주·판매계획 금액은 클라이언트 값 저장 + `num()` fallback 0.
- 원화 금액 대부분 Float. Decimal은 외자 `Purchase` 일부.
- `Purchase.accountingReflect`는 통관 잠금용이며 원장 반영이 아님. body로 true/false 가능.

### 1.4 UI

- `components/layout/sidebar.tsx`: 대시보드, 할 일, 캘린더, 견적/판매/발주/구매/재고, **매출·재무**, 메일, 환율, 기준정보, 사용자·권한. 회계 메뉴 없음.

### 1.5 CI / 테스트

- `.github/workflows/integration-tests.yml`: postgres:16 격리, `TEST_DATABASE_URL`, `prisma migrate deploy`, `npm test`, build, auth/item-search/session E2E, `npm run test:integration` skip=0 및 pass≥43, `tsc`, `git diff --check`.
- 설계: `docs/runtime-api-integration-tests.md`, `docs/prisma-migration-rollout.md`. Production URL/Neon main을 테스트 입력으로 쓰지 않음.
- 회계 전표 route/테스트는 없음.

---

## 2. 온보딩 A / B

게이트 화면(신규 Workspace 또는 회계 모듈 최초 진입): 상호, 사업자번호, 과세유형([세무사 확인]), 개업일, **fiscal year start month/day**(기본 1/1), `booksStartDate`(기본 2027-01-01), 국내 유통 확인, 기존 장부 유무. 사업연도 종료일은 저장하지 않고 start로부터 산출(3.1).

**유도:** 개업일 이전 영업, 기존 장부/세무사 기장, 재고·채권채무·고정자산·대출·기존 신고 중 하나라도 사실이면 경로 B를 기본 선택. 정정 가능. 우회 시 확인 문구 + AuditLog. 버튼 비활성으로 막지 않음.

### A 신규

화면 단계: 게이트 → 회사/연도 설정 → 표준 계정 채택/별칭 → Vendor 선택 → “실재 잔액 없음” 확인 → 개업 상태 미리보기 → OPERATOR 저장.

- 무투입: **0원 전표 생성 금지.** 개업 상태 레코드만.
- 실재 잔액이 있으면 기초전표 초안(차대 일치)만. 확정은 `ACCOUNTING_POST`.

### B 이관·병행

게이트 → 기준일([세무사 확인]) → 계정 매핑 업로드 → opening GL CSV → AR/AP CSV → 미리보기 → 병행 시작월 → `draft`/`tentative`.

---

## 3. 후보 스키마 (구현 시 additive, 이번 커밋 미적용)

### 3.1 Workspace 설정 (start만 저장)

- `fiscalYearStartMonth` Int (1–12), `fiscalYearStartDay` Int, `booksStartDate` Date, `bizRegNo?`, `onboardingPath`, `reconPolicy`.
- **fiscal end는 규칙으로 산출**(다음 개시일 전날). start/end를 둘 다 저장하지 않는다. 기본 1/1 → 종료 12/31. 비역년은 경고+[세무사 확인] 후 start만 저장. 달력 무효 일자는 400.

### 3.2 테넌트 엔터티와 workspace isolation

회계 후보 행은 **모두 명시적 `workspaceId` 컬럼**을 갖는다 (`GlAccount`, `JournalEntry`, `JournalLine`, `OpeningBalanceSet`, `AccountMap`, `ParallelRecon`, `AccountingGrant`, `AccountingPeriod`, `AccountingEvidence`).

- `JournalLine.workspaceId` 필수, `entryId` → `JournalEntry.id`.
- 쓰기: `line.workspaceId === entry.workspaceId === session.workspaceId`. 불일치 400.
- 조회: `WHERE workspaceId = :ws`. 인덱스는 workspace 선두.

### 3.3 필드 표

| 후보 | workspaceId | 기타 핵심 필드 | 인덱스 |
|---|---|---|---|
| GlAccount | 필수 | `code`, `name`, `class`, `normalBalance`, `vatType` none/input/output/import_vat, `partnerRequired`, `systemSeed`, `active` | unique(workspaceId, code) |
| JournalEntry | 필수 | `entryDate`, `processedAt`, `source` manual/opening, `status` **draft \| posted만**, `reversesEntryId?` `@unique`, `openingSetId?`, `memo` | (workspaceId, entryDate), (workspaceId, status), unique(reversesEntryId) |
| JournalLine | 필수 | `entryId`, `accountId`, **`vendorId?`**, `debit`, `credit` Decimal(18,0), `taxInvoiceDate?`, `dateDiffReason?` | (workspaceId, accountId), (workspaceId, vendorId) |
| OpeningBalanceSet | 필수 | `asOfDate`, `status` draft/tentative/locked/superseded | (workspaceId, asOfDate) |
| AccountMap | 필수 | source_code, fd_account_code, vat_type | unique(workspaceId, source_code) |
| ParallelRecon | 필수 | `yearMonth`, `status`, `variance`, `causeCode`, `reviewStatus` | unique(workspaceId, yearMonth) |
| AccountingGrant | 필수 | `userId`, `canPost`, `canClose` | unique(workspaceId, userId) |
| AccountingPeriod | 필수 | `yearMonth`, `closedAt`, `closedBy` | unique(workspaceId, yearMonth) |
| AccountingEvidence | 필수 | 3.6 | (workspaceId, journalEntryId), (workspaceId, reconId) |

금액: Decimal(18,0). Float 원장 금지.

### 3.4 Vendor 참조

`JournalLine.vendorId?` → `Vendor.id`. 같은 `workspaceId` 강제. UI는 join으로 `code`/`name` 표시. CSV `partner_code`는 `Vendor.code` → `vendorId`. 미해결은 전체 거부. 보조원장 필수 계정은 `vendorId` 필수.

### 3.5 역분개

채택: **단일 FK `JournalEntry.reversesEntryId?` `@unique`**(역분개 → 원전표만 저장). 원전표에 `reversedByEntryId`를 물리 저장하지 않는다. 원전표의 reversed 여부/`reversedBy`는 `JournalEntry.findUnique({ where: { reversesEntryId: originalId } })` 등 **query/derived**다.

- 원전표 `status`는 **posted 유지**. 직접 수정·삭제 409.
- 역분개는 별도 posted entry, 라인 차대 반대, `reversesEntryId` = 원전표 id.
- **원전표당 역분개 1개(권고, unique로 강제).** 재역분개가 필요하면 기존 역분개를 다시 역분개하는 별도 posted 체인이지 원전표에 두 번째 `reversesEntryId`를 달지 않는다.
- `status=reversed`를 쓰지 않는다.

### 3.6 증빙 `AccountingEvidence`

AuditLog.after에 파일명만 넣는 것은 증빙 SoT가 아니다.

필드: `id`, `workspaceId`, `provider` (unconfigured \| url_ref \| future_object_store), `providerKey` 또는 `externalUrl`, `originalFilename`, `mime`, `sizeBytes`, `sha256`, `uploadedByUserId`, `journalEntryId?`, `reconId?`, `retentionStatus`.

**연결 제약(정확히 하나):** `(journalEntryId IS NOT NULL AND reconId IS NULL) OR (reconId IS NOT NULL AND journalEntryId IS NULL)`. 둘 다 null(고아) 또는 둘 다 값(이중연결) 금지. 서비스 검증 400 + DB CHECK(또는 동등).

**URL/보안 최소 규칙:** `externalUrl`은 `http`/`https`만. 내부망·metadata·localhost·사설 IP·링크-로컬은 거부(SSRF 금지). host allowlist는 조직 설정(없으면 https 공인 호스트만). mime allowlist, size 상한, sha256 필수(바이너리 시) 또는 URL MVP에서는 hash optional + URL 길이 상한. AuditLog에는 `EVIDENCE_ATTACHED`와 metadata만.

파일 backend가 없으면 **바이너리 업로드는 blocker**. 좁은 MVP: `url_ref`.

### 3.7 onDelete / 보존

원장·이관·병행·증빙에 **Workspace `onDelete: Cascade`를 기본 제안하지 않는다.** Workspace 삭제 시 원장 처리(금지/아카이브/retention)는 별도 결정.

정상 API: JournalEntry/Opening/Period/Recon **물리 DELETE 없음**. posted는 역분개, period는 soft close/reopen+사유, opening은 superseded.

제한적 cascade: **`JournalLine` → `JournalEntry`만**. Evidence는 Restrict. 기존 AuditLog의 Workspace Cascade는 현행 사실이며 1단계에서 변경하지 않음.

### 3.8 재고 평가

1단계 `InventoryLayer`/`InventoryCostLayer` 없음. `valuation_pending`은 상태/증빙 개념. 수량 SoT는 기존 재고.

---

## 4. 권한

| 행위 | OPERATOR | ADMIN (grant 없음) | ACCOUNTING_POST | ACCOUNTING_CLOSE |
|---|---|---|---|---|
| 초안 전표 CRUD | 허용 | 초안만 (grant 없으면 posted 불가) | 허용 | — |
| posted / 역분개 | 403 | **403** | 허용 | — |
| 월마감/해제 | 403 | **403** | — | 허용 |
| 기초 locked / 승격 | 403 | **403** | 정책에 따라 POST 또는 CLOSE | 정책 |
| VIEWER | 조회 | 조회 | 조회 | 조회 |

`WorkspaceRole.ADMIN` ≠ 회계 권한. 부여 UI는 `/workspace-members` 확장 또는 회계 설정. 운영: 한 명에게 POST+CLOSE.

감사: 확정·역분개·마감·우회 온보딩·승격·CSV 거부에 `recordAuditEvent`. 삭제는 역분개만.

---

## 5. 공통 전표 검증 vs 원천문서

모든 수동/기초 전표:

1. Decimal 최소단위(원).
2. debit≥0, credit≥0.
3. 한 라인에서 debit·credit 중 한쪽만 >0.
4. **라인 수 ≥ 2.** 1줄 전표 400.
5. Σdebit = Σcredit, 아니면 400.
6. **`entryDate`와 `OpeningBalanceSet.asOfDate`를 섞지 않는다.**
    - 계약: `asOfDate` = 직전 장부 **기준일**(예: 2026-12-31 잔액). `booksStartDate`보다 이전일 수 있다.
    - 기초 게시 `JournalEntry.entryDate` = **`booksStartDate` 또는 열린 첫 회계기간 일자**(예: 2027-01-01). `source=opening`, `openingSetId` 연결.
    - **`entryDate >= booksStartDate`는 JournalEntry에만 적용.** historical `asOfDate`를 이 검사로 거부하지 않는다.
    - `asOfDate`는 `booksStartDate` **이전**(또는 동일 정책은 [세무사 확인])이어야 하며, 미래 asOfDate는 400.
7. **`entryDate`가 조직 사업연도(start 규칙)로 속한 기간**과 `AccountingPeriod` 매핑. 잘못된 일자 400.
8. posted 후 필드 불변. 정정은 역분개 전표(3.5).
9. 필수 보조원장 계정은 `vendorId` 필수.
10. 기간 정책:
    - **draft:** 미래 `entryDate` 허용(경고). 마감월 draft 저장은 허용, posted 전환 409.
    - **posted:** 마감월 409. 미래 일자 posted는 기본 400. 조직 정책 허용 시 경고+감사.
    - **역분개 posted:** `entryDate`는 **열린 기간만**. 마감월 409.
11. 세금계산서일 ≠ 매출일: 저장 허용, 사유 없으면 조회 플래그.

원천문서 전표(후속 자동분개): 해당 문서 서버 재계산·스냅샷·원문 잠금. 임차료·급여·조정 수동분개는 수량×단가 재계산 대상 아님.

---

## 6. CSV 계약 · unknown account

`accounts_map.csv`: source_code, source_name, fd_account_code, fd_account_name, vat_type.

`opening_gl.csv`: account_code, debit, credit, memo. 천단위 구분자 금지.

`opening_ar_ap.csv`: partner_code, partner_name, account_code, amount, as_of_date.

선택 `partners.csv`: partner_code, biz_no, name, partner_type. biz_no는 B2B 유형만 필수.

**unknown account code:** 업로드 전체 거부(400). 부분 적용 없음. 매핑 누락 행 목록 반환. 운영 전표도 미등록/비활성 계정 400. 세무사 코드표 없으면 수동전표 초안만 허용하고 월마감/승격/export는 정책 잠금 가능(우회 시 로그).

---

## 7. 병행 · 승격 AC

상태: parallel_open → reconciling → recon_ok | recon_failed → promoted.

승격 AC를 다음처럼 분리한다. **계정별 GL 잔액과 AR/AP 보조원장 합의 불일치는 0**이어야 한다(반올림 포함 잔차 0). 이 불일치를 variance로 흡수해 승격하지 않는다.

출고/도착 **timing**, **cut-off** 등 일시 차이는 잔차를 “0으로 본다”가 아니라 `accepted_exception`으로 **별도 추적**한다: 원인 코드, 근거(Evidence 또는 수기), 해결 예정 기간, 승인자. 예외가 열려 있으면 해당 월은 `recon_ok`가 될 수 있으나 **promoted 전에 모두 해소되거나 차기 월로 명시적 이월**되어야 한다(조직 정책).

`other_needs_tax_review`는 **promoted 전 0건**. 미분류 other를 예외로 승격하지 않는다.

그 외: 연속 N개월 절차 완료(기본 2), opening locked, grant 승인. 세무사 첨부는 권고. 수기 근거+reviewStatus 가능.

---

## 8. 파일별 작업 (승인 후) · UI 전환 원칙

**FinanceRecord는 1단계 원장 원천이 아니다 (out of scope).** `/finance` "매출·재무" 화면·의미는 유지한다. sidebar에 **별도 `회계` 네비게이션**을 추가한다. 1단계에서 `/finance`를 회계로 바꾸거나 숨기지 않는다. 라벨 통합은 이후 제품 결정.

| 영역 | 파일 (예정) | 내용 |
|---|---|---|
| schema | `prisma/schema.prisma` + migration | 위 후보 additive. Workspace cascade 남용 금지 |
| 권한 | `lib/workspace-auth.ts`, grants helper | POST/CLOSE 검사. ADMIN 단축 금지 |
| API | `app/api/gl-accounts/**`, `journal-entries/**`, `opening-balances/**`, `recon/**`, `accounting-periods/**`, evidence | workspace 필수, serializable 확정, 400/403/409 |
| 감사 | `lib/audit-log.ts` | 회계 resourceType 확장. 증빙은 이벤트/metadata만 |
| UI | **회계 그룹 신설**, `/finance` 유지 | 온보딩, 전표, 원장/시산표, 보조원장, 마감, grant |
| tests | integration + unit | 아래 매트릭스 |
| 금지 | 자동분개, COGS, InventoryCostLayer, Float 원장, Production db push | |

테스트 매트릭스(격리 PostgreSQL): workspace 교차 403/불변; VIEWER 쓰기 403; ADMIN posted 403; grant 확정 2xx; 1줄 전표 400; booksStartDate 이전 400; 차대 불일치 400; 0원 무투입 개업에 JournalEntry 0건; unknown account 400; 확정 수정 409; 역분개는 별도 posted이며 원전표는 posted 유지; 시산표 차변 합 = 대변 합; 보조원장 합=GL; 마감 후 posted 409; 승격 ADMIN 403.

---

## 9. 절차

migration-first: feature DB에서 reviewed migration → CI isolated-postgres → Edison QA → 제갈량 승인 → staging `migrate deploy` + read-back → Production 단일 migration(별도 승인) → 앱 배포. `docs/prisma-migration-rollout.md`. 이 문서 커밋은 migration을 만들지 않는다.

---

## 10. Out of scope / blockers

Out of scope: 반제, 연령, 자동분개, 재고원가/COGS, `InventoryCostLayer`, 신고서, 홈택스, 상각 자동화, 외화 원장, **FinanceRecord를 원장 원천으로 사용**, Float→Decimal 기존 문서(3단계), 바이너리 업로드(object store 전).

Blockers: 세무사 계정코드표(운영 적재); 회계 권한자 지정; 도착 인수 거래처 목록; 병행 N; 재고 평가법(원가 단계); 이관 명세; **객체 스토리지 없으면 파일 업로드**. URL 참조 MVP는 backend 없이 가능.

구현은 본 명세 승인 전까지 착수하지 않는다.
