import test from "node:test";
import assert from "node:assert/strict";
import {accountingAdminMessage} from "./accounting-admin-ui";
test("settings/grants UI translates management, posted-lock and explicit confirmation errors",()=>{
 for(const [message,status,part] of [["Forbidden",403,"관리"],["Accounting settings are locked after posting",409,"확정 전표"],["Explicit self grant confirmation is required",400,"본인"],["Explicit accounting settings confirmation is required",400,"실제"],["Accounting change reason is required (maximum 2000 characters)",400,"사유"]] as const){const result=accountingAdminMessage(Object.assign(new Error(message),{status}));assert.ok(result.includes(part));assert.ok(result.includes(String(status)));}
});
