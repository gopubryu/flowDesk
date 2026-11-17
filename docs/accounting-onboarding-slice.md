# 회계 시작 준비 — 최소 온보딩 구현 경계

## 제품 계약

- `/accounting/start`의 세 단계에서 사업 구분·장부/영업 이력, 실제 자금·증빙 참조, 계정 선택을 저장하고 이어한다. 기존 인증 `/onboarding`이나 일반 앱 접근을 바꾸지 않는다. 회사명은 `Workspace.name`이며 사업자번호·계좌번호·파일·URL은 수집하지 않는다.
- 활성 멤버 조회, ADMIN만 저장/미리보기/적용. ADMIN의 회계 POST/CLOSE 자동 부여 없음. 기존 수동전표 권한과 확정·역분개 구현은 유지한다.
- 개인·일반과세·국내 유통·기존 장부/실제 영업 명시적 없음만 적용 대상이다. 명시적 무투입은 state+audit만 남긴다. 필요한 계정이나 0원 전표를 만들어내지 않는다.
- 금액이 알려진 단일 실제 발생일의 현금/예금 차변과 별도로 입력한 사업주 투입/차입 대변만 균형 수동 `draft/manual` 전표를 만든다. 18자리 원화 정수 문자열/BigInt 사용. 차액 자본 자동 보정·자동 posting 없음. 미래일 draft는 기존 규칙대로 허용되며 확정 제한을 안내한다.
- 기존 장부·실제 영업은 `migration_required`, 법인·간이/면세/복합/모름·미정/복잡 자산은 `review_required`. 자산 보유만으로 이관 분류하지 않는다. NULL/미정과 0은 구별한다. 여러 날짜나 개시일 전 발생일을 조작하지 않는다.
- `prepared`는 시작 준비 기록/초안 생성일 뿐 원장 전체 준비·세무 인증·기초잔액 이관 완료가 아니다. 완료 결과는 wizard에서 재생성하지 않는다. 결과 링크는 기존 전표 편집기로 이어지며 현재 draft/posted 상태를 별도 조회한다.

## 영속화·원자성

- additive migration `20261115100000_accounting_onboarding`: workspace당 `AccountingOnboarding`, strict versioned input JSON, revision, settings snapshot, 적용 key/digest/result, 같은 workspace 전표 복합 FK. `GlAccount.semanticKey` nullable compound unique. 과거 계정은 NULL 유지, 자동 추론/backfill 없음.
- PUT `expectedRevision=0`은 최초 저장, 이후 정확한 revision만 저장한다. stale409는 기존 값을 덮어쓰지 않는다. preview는 조회만 한다.
- apply는 Serializable+bounded retry 안에서 활성 ADMIN, revision, 지원 조합, 현재 설정 확인 audit ID/값, 기존 전표, 계정 속성·코드·preview digest를 다시 검사한다. 계정 생성/명시 semantic 연결, optional draft, 상태/result, 최소 audit는 하나의 transaction이다.
- 동일 key+canonical payload는 원래 결과를 반환한다. 같은 key의 다른 payload, 다른 key의 완료 재적용은409+기존 결과다. Serializable 충돌은 기존 retry, unique 충돌은 rollback 후 재인가된 scoped read로 원래 결과 또는 최신 conflict를 반환한다.
- 기존 계정을 표시코드만으로 채택하지 않는다. 명시 ID 선택+동의와 active/class/normalBalance/VAT/partner 호환이 필요하다. 기존 이름·코드는 덮어쓰지 않는다. 일반 PATCH는 bound 계정의 의미 속성·활성 변경을 막되 코드/이름 별칭은 허용한다. generic API는 semanticKey를 받지 않는다.
- 현재 fiscal/books 값과 최신 명시 설정확인 audit가 일치해야 한다. 설정·확인 후 시작 정보를 다시 저장해야 하며, preview 이후 변경은 적용을 거부한다. audit에는 raw input/증빙 JSON을 복제하지 않는다.

## API

- `GET /api/accounting/onboarding?workspaceId=...`: 상태/입력/현재 설정/같은 workspace 계정 code+name projection. 미생성 조회는 생성하지 않음.
- `PUT /api/accounting/onboarding`: `{workspaceId, expectedRevision, input}`.
- `POST .../preview`: `{workspaceId, expectedRevision}` → 제한 사유, 필요한 계정, 적용 가능 여부, previewDigest.
- `POST .../apply`: `{workspaceId, expectedRevision, requestKey, previewDigest, confirm:true, reason}`. 입력은 저장된 state가 권위이며 actor/role은 서버에서 유도.

## 검증 경계

- domain/source/UI-message unit tests는 DB 없이 실행한다. frontend-only mocked browser smoke는 실제 화면/이벤트만 증명하며 실인증·저장을 증명하지 않는다.
- `lib/accounting-onboarding-runtime.integration.ts`의 10개 새 test block은 기존61에 더해 CI guard71을 요구한다. 실제 pass 수는 exact-SHA CI 로그에서 확인해야 한다. skip0/pipefail과 기존 browser suites는 유지한다.
- runtime은 역할/tenant/FK, zero/no-journal, cash·bank/명시 funding, replay/CAS, semantic 보호, settings/account freshness, 기존 전표 차단, row-lock barrier 경합, 실제 audit/전표 insert 실패 rollback을 검증한다. bare Promise.all 검사는 결정적 동시성 증거로 부르지 않으며, 별도 row-lock+pg_stat_activity barrier가 두 CAS writer 대기를 확인한다.
- CI fresh `migrate deploy`와 별도 `*_test` DB upgrade harness를 실행한다. upgrade는 승인 base SHA의 schema+기존 migration으로 기존 사용자 계정을 만든 뒤 새 migration을 배포하고, 기존 행 불변/semantic NULL/durable JSON/schema drift를 읽어 검증한다. 기존 DB reset/drop/backfill은 하지 않는다.
- `scripts/accounting-onboarding-ui-e2e.ts`는 새 Better Auth cookie context로 zero/resume, cash draft/link/무권한 확정, 두 tab stale409, B/간이 수집, real409/403 및 OPERATOR/VIEWER disabled를 검증한다. pageerror도 실패 처리한다.
- 로컬에는 허용된 PostgreSQL이 없어 real DB RED/GREEN, upgrade 실행, 실인증 browser 실행은 하지 않았다. exact-SHA CI, 독립 QA와 총괄 승인이 별도로 필요하다. Production/운영·개발 DB/env/배포 승인이 아니다.
