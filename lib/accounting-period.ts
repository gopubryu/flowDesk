import { AccountingError, dateOnly, object, text } from "./accounting-domain";
export const PERIOD_YEAR_MIN = 1900;
export const PERIOD_YEAR_MAX = 9998;
export const PERIOD_YEAR_ERROR = `Accounting year must be between ${PERIOD_YEAR_MIN} and ${PERIOD_YEAR_MAX}`;
export function parsePeriodYear(value: unknown): string {
  if(typeof value!=="string"||!/^\d{4}$/.test(value)||Number(value)<PERIOD_YEAR_MIN||Number(value)>PERIOD_YEAR_MAX)throw new AccountingError(PERIOD_YEAR_ERROR);
  return value;
}
export function assertPeriodPermission(role: string, grant: { canClose: boolean } | null) {
  if(!["ADMIN","OPERATOR"].includes(role)||!grant?.canClose)throw new AccountingError("Forbidden",403);
}
export function periodMutation(value: unknown, action: "close" | "reopen", closed: boolean) {
  const body=object(value);
  for(const key of Object.keys(body))if(!["workspaceId","reason"].includes(key))throw new AccountingError(`Unsupported field: ${key}`);
  let reason: string;
  try {reason=text(body.reason,"reason");}catch{throw new AccountingError("Accounting period reason is required (maximum 2000 characters)");}
  if(action==="close"?closed:!closed)throw new AccountingError(action==="close"?"Accounting period is already closed":"Accounting period is already open",409);
  return reason;
}
export type PeriodConfig = { booksStartDate: Date; fiscalYearStartMonth: number; fiscalYearStartDay: number };
export function periodMonth(value: unknown, config: PeriodConfig) {
  if(typeof value!=="string"||! /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value))throw new AccountingError("Invalid accounting month");
  parsePeriodYear(value.slice(0,4));
  const start=dateOnly(`${value}-01`), nextMonth=new Date(start);nextMonth.setUTCMonth(nextMonth.getUTCMonth()+1);
  if(nextMonth<=config.booksStartDate)throw new AccountingError("Accounting month precedes booksStartDate");
  const {fiscalYearStartMonth:month,fiscalYearStartDay:day}=config;
  if(!Number.isInteger(month)||month<1||month>12||!Number.isInteger(day)||day<1||day>31)throw new AccountingError("Invalid fiscal year settings");
  const fiscalDate=(year:number)=>dateOnly(`${String(year).padStart(4,"0")}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`);
  let fiscalStart=fiscalDate(start.getUTCFullYear());
  if(start<fiscalStart)fiscalStart=fiscalDate(start.getUTCFullYear()-1);
  const fiscalNext=fiscalDate(fiscalStart.getUTCFullYear()+1), fiscalEnd=new Date(fiscalNext.getTime()-86400000);
  return {yearMonth:value,start,nextMonth,fiscalYearStart:fiscalStart.toISOString().slice(0,10),fiscalYearEnd:fiscalEnd.toISOString().slice(0,10)};
}
