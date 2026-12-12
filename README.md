Open-source job flow hub for SMBs - Tasks, Calendar, Finance, Mail in one Next.js MVP.

# 플로우데스크 (FlowDesk)

중소기업(SMB)을 위한 **할 일 · 일정 · 매출 · 메일** 통합 업무 관리 MVP입니다.  
Next.js App Router + TypeScript + Tailwind CSS 기반의 클린 SaaS UI 데모입니다.

## 주요 기능

- **대시보드** (`/dashboard`) — 오늘 할 일, 다가오는 일정, 매출·미수금 스냅샷
- **할 일 칸반** (`/tasks`) — 할 일 / 진행 중 / 완료 컬럼, `@dnd-kit` 드래그 앤 드롭, CRUD
- **캘린더** (`/calendar`) — 월간 그리드, 일정 추가·수정·삭제
- **매출·정산** (`/finance`) — 거래 테이블, 합계 카드, Recharts 막대 차트
- **메일** (`/mail`) — 폴더·검색·읽기 창·작성/답장, localStorage 영속화

데이터는 브라우저 `localStorage`에 저장되며, 헤더의 **데모 초기화**로 샘플 데이터를 되돌릴 수 있습니다.

## Built with Grok

FlowDesk is built by a solo founder, with Grok as part of the development workflow.

- **Started with Grok Bot** — the early planning and building of FlowDesk was done with Grok Bot.
- **Moved to a Hermes Agent setup** — Grok then ran inside a self-hosted [Hermes Agent](https://github.com/NousResearch/hermes-agent) pipeline (Discord gateway) as the **planning and validation model**: drafting feature specs and reviewing ERP workflows (tasks, calendar, finance, mail) before implementation.
- **Current status** — the Grok subscription has lapsed, so this pipeline is paused.

**Next with Grok**

- Resume the Hermes Agent pipeline on Grok for planning and validation
- Use Grok Build as the coding agent for new modules
- Add in-app AI features via the Grok API, such as natural-language queries over tasks, schedules and finance data

> 한국어 요약: FlowDesk는 Grok Bot으로 시작해, 이후 Hermes Agent 파이프라인에서 Grok을 기획·검증 모델로 사용해 개발해 왔습니다. 현재는 구독이 끊겨 일시 중단 상태이며, 앞으로 Grok Build와 Grok API로 개발과 AI 기능을 확장할 계획입니다.

## 기술 스택

- Next.js 15 (App Router), React 19, TypeScript
- Tailwind CSS 3, lucide-react
- @dnd-kit (core / sortable), date-fns, recharts
- clsx, tailwind-merge, class-variance-authority
- shadcn 스타일 UI 컴포넌트 (수동 구성)

## 실행 방법

```bash
cd flowDesk
npm install
npm run dev
```

브라우저에서 [http://localhost:3000](http://localhost:3000) 을 엽니다. 루트(`/`)는 대시보드로 이동합니다.

### 기타 스크립트

| 명령 | 설명 |
|------|------|
| `npm run dev` | 개발 서버 |
| `npm run build` | Neon 스키마 동기화 후 프로덕션 빌드 |
| `npm start` | 빌드 결과 실행 |
| `npm run lint` | ESLint |

### 데이터베이스 배포

`npm run build`는 `prisma db push --skip-generate`를 먼저 실행합니다. 현재 저장소에 Prisma migration 이력이 없기 때문에 배포 시 Neon에 필요한 테이블을 안전하게 추가하기 위한 실용적 선택입니다. 운영 스키마 변경 이력이 필요해지면 Prisma Migrate로 전환해야 합니다. 빌드 환경에는 `DATABASE_URL`과 `DATABASE_URL_UNPOOLED`가 모두 필요합니다.

## 프로젝트 구조

```
flowDesk/
├── app/
│   ├── layout.tsx          # 루트 레이아웃 + StoreProvider
│   ├── globals.css
│   ├── page.tsx            # / → /dashboard 리다이렉트
│   ├── dashboard/page.tsx
│   ├── tasks/page.tsx
│   ├── calendar/page.tsx
│   ├── finance/page.tsx
│   └── mail/page.tsx
├── components/
│   ├── layout/             # sidebar, header, app-shell
│   └── ui/                 # button, card, input, badge, dialog, ...
├── lib/
│   ├── types.ts
│   ├── mock-data.ts        # 한국어 데모 시드
│   ├── store.tsx           # Context + localStorage
│   └── utils.ts
├── package.json
├── tsconfig.json
├── tailwind.config.ts
└── next.config.ts
```

## 참고

- 백엔드/인증 없음 — 클라이언트 상태만 사용합니다.
- 패키지 설치 후 최초 실행 시 `next-env.d.ts`가 갱신될 수 있습니다.
- UI 카피는 한국어이며, 데모 거래처·미팅·매출 데이터가 포함되어 있습니다.

---

© FlowDesk MVP — 플로우데스크
