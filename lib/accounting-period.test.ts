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
test("fiscal boundary rejects unsupported 9999 explicitly before the four-digit parser overflows", () => {
  const config={booksStartDate:new Date("1900-01-01"),fiscalYearStartMonth:1,fiscalYearStartDay:1};
  for(const month of ["9999-02","1899-12"])assert.throws(()=>periodMonth(month,config),{status:400,message:"Accounting year must be between 1900 and 9998"});
  for(const year of [1900,9998])for(let month=1;month<=12;month++)assert.doesNotThrow(()=>periodMonth(`${year}-${String(month).padStart(2,"0")}`,config));
  assert.equal(periodMonth("9998-12",config).fiscalYearEnd,"9998-12-31");
  assert.equal(periodMonth("9998-04",{...config,fiscalYearStartMonth:4}).fiscalYearEnd,"9999-03-31");
  assert.equal(periodMonth("1900-01",{...config,fiscalYearStartMonth:4}).fiscalYearStart,"1899-04-01");
  assert.equal(periodMonth("2024-02",{...config,fiscalYearStartMonth:3}).fiscalYearEnd,"2024-02-29");
  assert.equal(periodMonth("2025-02",{...config,fiscalYearStartMonth:3}).fiscalYearEnd,"2025-02-28");
});
test("month validation applies booksStartDate and organization fiscal year, including leap/month boundaries", () => {
  const config={booksStartDate:new Date("2025-02-15"),fiscalYearStartMonth:4,fiscalYearStartDay:1};
  assert.equal(periodMonth("2025-02",config).fiscalYearStart,"2024-04-01");
  assert.equal(periodMonth("2025-04",config).fiscalYearStart,"2025-04-01");
  assert.equal(periodMonth("2025-04",config).fiscalYearEnd,"2026-03-31");
  for(const value of ["2025-00","2025-13","2025-2","2025-02-01","0000-01",null,"2025-01"]) assert.throws(()=>periodMonth(value,config));
  assert.equal(periodMonth("2024-02",{...config,booksStartDate:new Date("2020-01-01")}).nextMonth.toISOString().slice(0,10),"2024-03-01");
});
