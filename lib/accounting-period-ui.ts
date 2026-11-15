import { accountingMessage } from "./accounting-ui";
import { PERIOD_YEAR_ERROR, PERIOD_YEAR_MIN, PERIOD_YEAR_MAX } from "./accounting-period";
const messages:Record<string,string>={
 [PERIOD_YEAR_ERROR]:`지원 연도는 ${PERIOD_YEAR_MIN}~${PERIOD_YEAR_MAX}년입니다. 범위 안의 연도를 입력하세요.`,
 "Duplicate account or reversal":"월 상태가 다른 작업과 충돌했습니다. 새로고침 후 마감 여부를 확인하세요.",
 Forbidden:"월 마감·해제에는 별도 ACCOUNTING_CLOSE 권한이 필요합니다. 회계 담당자에게 문의하세요.",
 "Accounting period is already closed":"이미 마감된 월입니다. 새로고침 후 상태를 확인하세요.",
 "Accounting period is already open":"이미 열린 월입니다. 새로고침 후 상태를 확인하세요.",
 "Accounting period reason is required (maximum 2000 characters)":"마감·해제 사유를 1~2000자로 입력하세요.",
 "Invalid accounting month":"월은 YYYY-MM 형식으로 선택하세요.",
 "Invalid accounting year":"조회 연도는 4자리로 입력하세요.",
 "Accounting month precedes booksStartDate":"회계 개시일 이전 월입니다. 개시일이 속한 월 이후를 선택하세요.",
 "Invalid fiscal year settings":"조직의 회계연도 시작 설정을 회계 담당자에게 확인하세요.",
};
export function periodMessage(error:unknown){
 if(!(error instanceof Error)||!messages[error.message])return accountingMessage(error);
 const status="status" in error?`[${error.status}] `:"";
 return status+messages[error.message];
}
export type PeriodRow={yearMonth:string;status:"open"|"closed";closedAt:string|null;closedBy:string|null;closedByName:string|null;fiscalYearStart:string;fiscalYearEnd:string};
export type PeriodList={workspaceId:string;canClose:boolean;booksStartDate:string;fiscalYearStartMonth:number;fiscalYearStartDay:number;periods:PeriodRow[]};
