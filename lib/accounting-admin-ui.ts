import {periodMessage} from "./accounting-period-ui";
const messages:Record<string,string>={
 Forbidden:"설정·회계권한 관리는 ADMIN만 가능합니다. 대상은 같은 업무공간의 활성 ADMIN/OPERATOR여야 합니다.",
 "Accounting settings are locked after posting":"확정 전표가 있어 회계 개시일·사업연도를 변경할 수 없습니다. 현재 값의 확인만 가능합니다.",
 "Explicit self grant confirmation is required":"본인 회계권한 변경 확인란을 명시적으로 선택하세요.",
 "Explicit accounting settings confirmation is required":"조직의 실제 회계기준과 저장된 값을 확인하고 확인란을 선택하세요.",
 "Accounting change reason is required (maximum 2000 characters)":"변경 사유를 1~2000자로 입력하세요.",
 "Explicit accounting grant flags are required":"전표 확정과 월 마감 권한을 각각 명시적으로 선택하세요.",
 "Invalid date":"실제로 존재하는 날짜를 입력하세요. 매년 반복되는 사업연도 시작일에는 2월 29일을 사용할 수 없습니다.",
};
export function accountingAdminMessage(error:unknown){
 if(!(error instanceof Error)||!messages[error.message])return periodMessage(error);
 return `${"status" in error?`[${error.status}] `:""}${messages[error.message]}`;
}
export type AccountingSettings={workspaceId:string;fiscalYearStartMonth:number;fiscalYearStartDay:number;booksStartDate:string;canManage:boolean;confirmed:boolean;postedLocked:boolean};
export type AccountingGrantMember={userId:string;name:string;role:string;isActive:boolean;eligible:boolean;canPost:boolean;canClose:boolean};
