# 회계 기본 UI 슬라이스 인수인계

## 범위와 기준

- 기준: `a2847504d5c348598d26a7709e15d3a653d8d7f6`, `feat/auth-workspace`.
- 첫 서버 슬라이스의 exact-SHA CI runtime 증거와 대체 독립 static/unit CONDITIONAL_PASS는 별개 근거다. Edison 전달 장애를 독립 QA PASS로 바꾸지 않는다.
- 이번 범위는 기본 UI뿐이다. Production/운영 DB 접근·migration·배포, schema/env 변경 없음. 다음 슬라이스 착수 금지.

## 변경

- 데스크톱·모바일 별도 회계 그룹과 `/accounting` landing. `/finance` 코드·경로·표시 유지.
- `/accounting/accounts`: workspace별 조회, 생성, 활성/비활성. VIEWER/권한 미확인 시 write disabled+사유.
- `/accounting/journals`: 날짜·적요 필터, 목록, 새 전표 action.
- `/accounting/journals/new`, `/accounting/journals/[id]`: 수동 초안, 계정/거래처 CodeNameField 검색팝업(버튼·Enter·더블클릭), 최소 2행, XOR 입력, BigInt 원 단위 합계, 저장·상세·확정·역분개.
- 확정 전표 편집 차단, 원전표/역분개 결과 링크. 확정은 저장된 값만 대상으로 하며 미저장 수정 중에는 action 차단.
- grant 없는 ADMIN/OPERATOR/VIEWER도 확정/역분개 버튼을 숨기지 않는다. disabled와 ACCOUNTING_POST 사유 표시. 서버 guard는 그대로 최종 방어선.
- 최소 GET `/api/accounting/context?workspaceId=...`: 기존 membership guard로 401/403, 현재 사용자 POST grant/role/booksStartDate와 scoped vendor `id/code/name`만 반환. Vendor 기존 공개 API는 id를 숨기므로 FK 선택에 이 read-only projection이 필요하다. grant 변경·마감 API 없음.
- 403/409, 마감/개시일/미래 확정, 비활성 계정/거래처/금액 오류를 상태코드와 한국어 조치 안내로 표시.

## 실제 RED → GREEN 실행 근거

각 항목은 테스트 추가 → 아래 focused 명령의 예상 실패 → 최소 구현 → 같은 명령 성공 순서로 실행했다.

| 동작 | RED | GREEN 명령 |
|---|---|---|
| role/grant fail-closed, 한국어 오류 | accounting-ui 모듈 부재 | `npx tsx --test lib/accounting-ui.test.ts` |
| 정확한 18자리 합계·XOR·한줄/소수 차단 | journalPreview 미구현 TypeError, 기존 2개 pass/신규 1 fail | 위 명령 3 pass |
| context membership/grant | route 파일 부재 | `npx tsx --test lib/accounting-ui-contract.test.ts` |
| 별도 nav/기존 finance 유지 | accounting group assertion 실패 | 위 명령 |
| GL 생성/활성·권한 | accounts 화면 부재 | 위 명령 |
| 전표 목록 새 action gate | journals 화면 부재 | 위 명령 |
| scoped vendor FK projection | vendor.findMany assertion 실패 | 위 명령 |
| 검색 모든 진입점 gate | CodeNameField 부재 | 위 명령 |
| 초안 입력·합계·posted immutable | JournalEditor 부재 | 위 명령 |
| post/reverse 권한·원전표 링크 | action source assertion 실패 | 위 명령 |
| browser harness CI wiring | script 부재 | 위 명령 |
| 요청 entry 로딩 전 fail-closed | entryReady assertion 실패 | 위 명령 |

- 이 RED 증거는 pure unit/source-contract 수준이다. 실제 PostgreSQL/browser runtime의 구현 전 RED를 실행했다고 주장하지 않는다.
- 마지막 focused 결과: UI unit 3개, source contract 10개 GREEN.
- 로컬 전체: `npm test` 157 pass / 0 fail / 0 skipped, `npx prisma generate`, `npx tsc --noEmit`, `npm run build` 성공(48 static pages), `git diff --check` 성공. 기존 비회계 lint 경고 유지.
- 로컬 Edge headless: API를 명시적으로 mock한 프론트엔드 smoke에서 계정/거래처 팝업·초안·확정·역분개·VIEWER gate 성공. 이것은 실제 인증/DB 증거가 아니다. 서버는 연결 불가한 loopback test URL로 실행했고 검증 후 종료.

## CI와 실제 브라우저 검증

- 기존 runtime test block 안에 context 401/403, grantless ADMIN false, VIEWER grant 무시, OPERATOR explicit grant true, vendor projection의 cross-tenant 배제를 추가했다. 별도 test block 추가가 아니므로 기존 guard **51** 유지. skip=0·pipefail 유지.
- `npx tsx scripts/accounting-ui-e2e.ts`: loopback `*_test` DB allowlist와 HTTP loopback gate 통과 후에만 fixture 생성. 실제 Better Auth signup/cookie와 Chromium 사용.
- GL UI 생성·활성 toggle → required vendor 선택 → 균형 draft 저장 → grant 없는 ADMIN disabled/서버403 → grant 부여 → stale grant revoked 시 실제 UI403 한국어 → closed-period UI409 한국어 → 실제 확정·편집불가 → 역분개·원전표 링크 → DB exact balance/audit read-back → VIEWER disabled/서버403.
- grant/period fixture 변경은 CI ephemeral DB에서만 수행하며 제품의 grant/period mutation API를 만들지 않는다. fixture는 job 종료 시 컨테이너와 함께 폐기한다.
- screenshots `accounting-ui-posted.png`, `accounting-ui-viewer.png`를 CI artifact로 보존한다.
- 이 문서는 push 전 작성되므로 exact-SHA CI run ID/결론은 최종 보고에서 별도로 read-back한다. CI 실패 시 승인 완료로 표현하지 않는다.

## Known gaps / 제외

- 기존 공통 Dialog는 완전한 focus trap/inert background를 제공하지 않는다. 새 팝업은 focus 복귀·Escape·키보드 버튼을 제공하지만 screen-reader/focus-trap 전문 감사를 완료하지 않았다.
- 전표 목록은 소규모 데이터 전제의 client 필터이며 서버 pagination 없음. 다중 workspace 선택은 기존 activeWorkspaceId 규칙(활성 workspace 하나)에 따름.
- 역할/grant 변경은 화면 재조회 전까지 stale일 수 있다. 실행 시 서버 403이 차단하며 실제 E2E로 검증한다.
- native confirm 사용. 신규 계정 코드의 세무 최종 매핑을 확정하지 않는다.
- 제외: AccountingPeriod close/open UI/API, grant 관리 API, 온보딩, opening CSV, 병행대사, 증빙 URL, 자동분개, FinanceRecord 연동, 재고 원가/COGS.
- 독립 QA와 총괄 승인 전 다음 슬라이스·Production 진행 금지.
