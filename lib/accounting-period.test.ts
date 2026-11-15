import assert from "node:assert/strict";
import test from "node:test";
import { periodMonth, assertPeriodPermission, periodMutation } from "./accounting-period";
test("only explicit CLOSE permits close/reopen and required reasons and transitions are validated", () => {
  for(const role of ["ADMIN","OPERATOR","VIEWER"])for(const grant of [null,{canPost:true,canClose:false}])assert.throws(()=>assertPeriodPermission(role,grant),{status:403});
  assert.throws(()=>assertPeriodPermission("VIEWER",{canClose:true}),{status:403});
  assert.doesNotThrow(()=>assertPeriodPermission("ADMIN",{canClose:true}));assert.doesNotThrow(()=>assertPeriodPermission("OPERATOR",{canClose:true}));
  for(const action of ["close","reopen"] as const){for(const reason of [undefined,"", "  ", 1, "x".repeat(2001)])assert.throws(()=>periodMutation({reason},action,action==="reopen"),{status:400});}
  assert.equal(periodMutation({reason:"  확인됨 "},"reopen",true),"확인됨");
  assert.throws(()=>periodMutation({reason:"duplicate"},"close",true),{status:409});
  assert.throws(()=>periodMutation({reason:"duplicate"},"reopen",false),{status:409});
  assert.throws(()=>periodMutation({reason:"x",closedBy:"forged"},"close",false),{status:400});
});
test("month validation applies booksStartDate and organization fiscal year, including leap/month boundaries", () => {
  const config={booksStartDate:new Date("2025-02-15"),fiscalYearStartMonth:4,fiscalYearStartDay:1};
  assert.equal(periodMonth("2025-02",config).fiscalYearStart,"2024-04-01");
  assert.equal(periodMonth("2025-04",config).fiscalYearStart,"2025-04-01");
  assert.equal(periodMonth("2025-04",config).fiscalYearEnd,"2026-03-31");
  for(const value of ["2025-00","2025-13","2025-2","2025-02-01","0000-01",null,"2025-01"]) assert.throws(()=>periodMonth(value,config));
  assert.equal(periodMonth("2024-02",{...config,booksStartDate:new Date("2020-01-01")}).nextMonth.toISOString().slice(0,10),"2024-03-01");
});
