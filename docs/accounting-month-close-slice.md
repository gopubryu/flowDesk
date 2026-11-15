# 월 마감·마감 해제 서버/UI 슬라이스

## 이어받은 상태와 범위

- 기준 HEAD/origin: `efaeb796ba53635aab31c1095b01c72fd9ee59ec`.
- 기존 세션의 월 마감 API/service/UI/test/CI 미커밋 변경을 총괄 승인으로 **보존하여 이어받았다**. reset/clean/stash/재구현하지 않았다. 기존 변경 전체를 다시 읽고 승인 범위임을 확인했다.
- 기존 전표·계정과목 구현과 `/finance`는 변경하지 않는다. 공통 Dialog focus trap/inert, pagination, stale grant visual delay는 기존 non-blocking backlog로 유지한다.
- Production/운영 DB 접근·migration·배포·schema/env 변경 없음. 기존 AccountingPeriod와 AuditLog만 사용한다.

## API 계약

- GET `/api/accounting/periods?workspaceId=...&year=YYYY`
  - 기존 workspace membership guard(ADMIN/OPERATOR/VIEWER)로 보호. 401/403 관례 유지.
  - 4자리 조회 연도의 개시월 이후 달력 월을 반환. 미생성 기간은 virtual open이며 GET이 DB row를 만들지 않는다.
  - `periods[]`: yearMonth/status/closedAt/closedBy/closedByName/fiscalYearStart/fiscalYearEnd.
  - 현재 사용자의 별도 `canClose`, booksStartDate와 회계연도 시작 설정 반환. UI는 raw actor ID 대신 이름 표시.
- POST `/api/accounting/periods/[month]/close`, `/reopen`
  - body: `{ workspaceId, reason }`; month는 엄격한 YYYY-MM. 미지원 필드 거부.
  - 활성 ADMIN/OPERATOR + 별도 `canClose=true`만 허용. 시스템 ADMIN 자동 권한 없음. canPost-only, grant 없음, VIEWER는 403. canClose-only는 마감 가능하지만 post 권한을 얻지 않는다.
  - close/reopen 모두 공백 제거 후 1~2000자 사유 필수(400). 중복 close 또는 이미 open인 reopen은 409.
  - booksStartDate 이전 월 거부. 개시일이 월 중간이면 해당 월 마감은 가능하나 개시일 이전 전표는 기존 journal 검증이 거부한다.
  - 월 단위 잠금은 달력 월 전체이며, 조직 회계연도 설정은 월 시작일 기준 FY 경계 표시에 사용한다. 회계연도 시작이 월 중간인 조직의 월 전체 잠금 의미를 UI에 명시한다.
  - 같은 Serializable transaction 안에서 membership/grant 재확인 → 월/전이/사유 검증 → upsert → audit. P2034는 기존 최대 3회 retry 규칙.
  - closedAt/closedBy는 서버 시각·session actor에서만 결정한다. reopen은 현재 잠금을 null로 만들고 감사 이력에 이전 closedAt/closedBy를 보존한다.
- audit: `ACCOUNTING_PERIOD_CLOSED` / `ACCOUNTING_PERIOD_REOPENED`, `resourceType=AccountingPeriod`, workspace/actor/reason/before/after를 같은 트랜잭션에 저장한다. audit 실패 시 상태 변경도 rollback.
- 마감 후에도 draft 저장·수정 허용. 해당 월 날짜의 post/reverse는 기존 서버 검증으로 409. 확정 전표 자체는 항상 불변이다. 열린 월 날짜로 정정 역분개하는 기존 규칙은 유지한다.

## UI

- 데스크톱/모바일 회계 그룹에 `/accounting/periods` 추가.
- 연도별 월 상태/마감 시각/마감자와 회계연도 표시, close/reopen 사유 입력 dialog.
- canClose 없음·로딩·실패 시 action disabled + ACCOUNTING_CLOSE 사유. 서버 403/409를 한국어 조치 안내로 표시.
- 요청 순번으로 오래된 연도 응답 폐기, 중복 처리 중 버튼 잠금, 사유 필수, 취소/Escape 후 focus 복귀.

## 기존 RED/GREEN 근거(이어받음)

실제로 기존 세션에서 실행한 순서를 보존한다. 사후 runtime RED로 꾸미지 않는다.

- `npx tsx --test lib/accounting-period.test.ts`: period module 부재 RED → month/fiscal/booksStart validation GREEN → permission/mutation 미구현 RED → grant/reason/transition GREEN(2 tests).
- `npx tsx --test lib/accounting-period-contract.test.ts`: service/routes 파일 부재 RED → 구현 GREEN; UI 파일 부재 RED → 구현 GREEN; browser harness 부재 RED → 구현 및 CI wiring GREEN.
- `npx tsx --test lib/accounting-period-ui.test.ts`: module 부재 RED → Korean status/action messages GREEN.
- `npx tsx --test lib/accounting-routes.test.ts`: guard55 기대와 기존51 불일치 RED → workflow55 GREEN.
- 기존 로컬 전체 unit 167 pass, generate/tsc/build(49 pages) 성공.
- 로컬 mocked-browser 서버 실행 명령은 승인 시간 초과로 **실행되지 않았다**. 이를 브라우저 PASS 근거로 쓰지 않는다.

## 이번 이어서 검증하는 범위

- 기존 변경 전체 read/diff를 확인하고 ADMIN-no-grant 부정 요청 및 close-vs-post 동시성 assertion을 기존 신규 runtime block 안에 보강한다.
- runtime 총 신규 **4개 test block**: independent CLOSE/RBAC/validation, close-reopen lifecycle/audit/closed journal, workspace isolation/foreign data unchanged, concurrent close + close-vs-post.
- 마지막 동시성 case는 겹친 요청의 유효 serial 순서(post→close는 200, close→post는 409)를 허용하고, DB 상태·posting audit 수를 검증한다. close 완료 후 생성한 추가 draft의 post는 반드시 409이며 draft 보존을 read-back한다.
- 기존51+신규4이므로 runtime guard **55**, skipped=0, pipefail 유지. 임계값 완화·skip 추가 없음.
- 실제 PostgreSQL/browser의 구현 전 RED는 로컬 isolated DB 부재로 실행하지 못했다. 실행 증거는 exact-SHA CI 결과로 별도 보고한다.
- `scripts/accounting-period-ui-e2e.ts`: loopback `*_test` allowlist와 실제 Better Auth cookie/Chromium. POST-only denial → CLOSE grant → UI close + 사유/처리자 → closed draft201/post409/reverse409 → reopen reason400 → stale grant UI403 → UI reopen → post200 → audit 사유·actor read-back → VIEWER UI/API denial.
- 기존 journal/account browser E2E도 그대로 실행한다. 이미지 `accounting-ui-period-closed.png`, `accounting-ui-period-viewer.png`는 기존 CI artifact에 포함한다.
- 이번 오류 안내 보강: unique-conflict 409가 계정 오류가 아닌 월 상태 충돌로 안내되는지 새 assertion RED → 최소 mapping 추가 → focused GREEN을 실제 실행했다.
- 이번 로컬 재검증: unit 167 pass / 0 fail / 0 skip, Prisma generate·tsc·build(49 pages)·diff-check 성공. DB 없는 음성 검증은 tests55/pass0/fail1/skip54, 실제 exit1로 fail-closed 확인(실제 DB 성공 근거가 아님).
- local unit/generate/tsc/build/diff는 재실행하고 최종 보고에서 실제 결과를 구분한다. CI 실패 시 추가 커밋 없이 중단 보고한다.

## Known gaps와 제외

- 로컬 PostgreSQL 설치/운영 DB 우회 검증 금지. 실제 인증/DB 브라우저 E2E는 CI ephemeral PostgreSQL16에서만 실행한다.
- 미래 월을 미리 마감하는 별도 정책은 추가하지 않는다. 미래 날짜 전표 확정은 기존 서버 규칙이 차단한다.
- 마감 해제는 재조회 후에 반영되며, 감사 이력은 AuditLog에 보존된다. 이 슬라이스는 별도 감사 이력 viewer나 권한 관리 화면을 만들지 않는다.
- 범위 밖: onboarding, opening CSV, recon, evidence, automatic posting, FinanceRecord integration, inventory cost/COGS, Production.
- 독립 QA·총괄 승인 전 다음 슬라이스로 가지 않는다.

## 승인된 날짜 경계 corrective commit

- 독립 QA가 `9999-02`의 다음 회계연도 10000을 4자리 parser가 거부하는 결함을 재현했다. 이번 수정은 이 날짜 계약만 다룬다.
- 최소안: 월 마감 지원 연도를 **1900~9998**로 명시한다. 현재 개시일 2027과 일반 업무 연도에 영향이 없고, 직전/다음 회계연도는 1899~9999로 4자리 날짜 계산 범위 안에 남는다. 전역 journal 날짜 parser를 바꾸거나 확장 연도 format을 도입하지 않는다.
- `parsePeriodYear` 및 MIN/MAX/ERROR를 공통 정의하여 month mutation, year list API, UI validation/min/max/안내가 같은 정책을 쓴다. API도 9999/1899를 명시적 범위 오류400으로 거부한다. UI만 제한하지 않는다.
- regression RED 실제 결과: 기존 `periodMonth("9999-02")`는 기대한 명시적 지원 범위 오류 대신 `Invalid date`를 던져 assertion 실패. 최소 validator 연결 후 GREEN. 별도로 API/UI 공통 validator contract 및 한국어 범위 안내 RED→GREEN을 실행했다.
- 경계 테스트: 1900·9998의 12개월, 직전 회계연도1899, 다음 회계연도9999, 4월 시작 FY, 윤년2024-02-29/평년2025-02-28.
- 기존 runtime block 안에서 year9998 목록200/12개월, year9999·1899 목록400, 9999-02 close/reopen400과 정확한 error body를 추가한다. runtime guard55와 skip 규칙은 바꾸지 않는다.
- 기존 browser E2E 뒤에 공통 min/max, UI9999 한국어 오류, API9999=400, year9998-12 실제 렌더링 검증을 추가한다.
- QA note는 별도 잔여 사항으로 유지: Promise.all 경합 테스트의 deterministic barrier 부재, audit 실패 시 realDB rollback injection 미검증. 이번 commit에서 변경하지 않는다.
