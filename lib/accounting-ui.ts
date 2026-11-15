import { parseKrw } from "./accounting-domain";
export function journalPreview(lines: { debit: string; credit: string }[]) {
  let debit = BigInt(0), credit = BigInt(0), valid = lines.length >= 2 && lines.length <= 500;
  for (const line of lines) {
    try {
      const d = BigInt(parseKrw(line.debit)), c = BigInt(parseKrw(line.credit));
      debit += d; credit += c;
      if ((d === BigInt(0)) === (c === BigInt(0))) valid = false;
    } catch { valid = false; }
  }
  return { debit: debit.toString(), credit: credit.toString(), valid: valid && debit === credit };
}
export type AccountingContext = { vendors: { id: string; code: string; name: string }[]; workspaceId: string; role: string; canPost: boolean; booksStartDate: string };
export function accountingAccess(context: { role: string; canPost: boolean } | null) {
  const write = !!context && ["ADMIN", "OPERATOR"].includes(context.role);
  const post = write && context?.canPost === true;
  return { write, post, writeReason: write ? "" : "조회 전용입니다. ADMIN 또는 OPERATOR 권한이 필요합니다.", postReason: post ? "" : "전표 확정·역분개에는 별도 ACCOUNTING_POST 권한이 필요합니다. 회계 담당자에게 요청하세요." };
}
const messages: Record<string, string> = {
  Forbidden: "이 작업의 권한이 없습니다. 회계 담당자에게 권한을 확인하세요.",
  Unauthorized: "로그인이 만료되었습니다. 다시 로그인하세요.",
  "Accounting period is closed": "마감된 기간입니다. 열린 기간의 전표일을 선택하거나 회계 담당자에게 문의하세요.",
  "Entry date precedes booksStartDate": "회계 개시일 이전입니다. 표시된 개시일 이후 날짜를 입력하세요.",
  "Future posting is not allowed": "미래 날짜는 확정할 수 없습니다. 초안으로 보관하거나 전표일을 확인하세요.",
  "Journal transition is not allowed": "이미 확정되었거나 역분개된 전표입니다. 새로고침하여 상태를 확인하세요.",
  "Duplicate account or reversal": "중복 계정코드 또는 이미 처리된 역분개입니다. 목록을 새로고침하세요.",
  "Concurrent accounting change; retry request": "다른 작업과 충돌했습니다. 새로고침 후 다시 시도하세요.",
  "At least two lines required (maximum 500)": "전표는 2~500개 행이 필요합니다.",
  "Each line requires exactly one positive debit or credit": "각 행은 차변·대변 중 한쪽에만 양수를 입력하세요.",
  "Debit and credit totals must match": "차변·대변 합계를 일치시키세요.",
  "Vendor is required for this account": "이 계정은 거래처가 필수입니다. 거래처 검색에서 선택하세요.",
  "Unknown vendor": "현재 업무공간의 거래처를 다시 선택하세요.",
  "Unknown or inactive account": "현재 업무공간의 활성 계정과목을 다시 선택하세요.",
  "Invalid amount": "금액은 원 단위 정수(최대 18자리)로 입력하세요. 소수·음수는 허용되지 않습니다.",
  "Not found": "전표 또는 계정이 없습니다. 현재 업무공간과 목록을 확인하세요.",
};
export function accountingMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const status = error && typeof error === "object" && "status" in error ? String(error.status) : "";
  return `${status ? `[${status}] ` : ""}${messages[message] ?? "처리하지 못했습니다. 입력값·연결 상태를 확인한 뒤 다시 시도하세요."}`;
}
