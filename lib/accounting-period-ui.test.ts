import assert from "node:assert/strict";
import test from "node:test";
import { periodMessage } from "./accounting-period-ui";
test("period errors keep status and show actionable Korean close/reopen guidance",()=>{
 for(const [message,status,part] of [["Accounting year must be between 1900 and 9998",400,"1900~9998"],["Duplicate account or reversal",409,"월 상태"],["Forbidden",403,"ACCOUNTING_CLOSE"],["Accounting period is already closed",409,"새로고침"],["Accounting period is already open",409,"새로고침"],["Accounting period reason is required (maximum 2000 characters)",400,"사유"],["Invalid accounting month",400,"YYYY-MM"],["Accounting month precedes booksStartDate",400,"개시일"]] as const){const output=periodMessage(Object.assign(new Error(message),{status}));assert.ok(output.includes(part));assert.ok(output.includes(String(status)));}
});
