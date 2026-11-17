import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import * as domain from "./accounting-onboarding";

const {parseOnboarding, classifyOnboarding}=domain;
const line=(kind:string, amount:string|null="123", date="2025-01-02")=>({kind,amount,actualEventDate:date,valuationStatus:amount===null?"pending":"known",evidenceKind:"bank_record",evidenceReference:"local-book-A"});
test("known single-date cash needs explicit balanced owner funding, not a plug",()=>{
 const input=parseOnboarding({...zeroInput,zeroConfirmed:false,lines:[line("cash"),line("owner_contribution")]});
 assert.equal(classifyOnboarding(input,"2020-01-01").outcome,"manual_draft");
 assert.deepEqual(classifyOnboarding(input,"2020-01-01").keys,["asset.cash","equity.owner_contribution"]);
 for(const lines of [[line("cash")],[line("cash",null),line("owner_contribution")],[line("cash","0"),line("owner_contribution","0")],[line("cash"),line("borrowing","122")],[line("bank"),line("borrowing","123","2025-01-03")],[line("merchandise",null)],[line("fixed_asset")]]){
  assert.equal(classifyOnboarding(parseOnboarding({...zeroInput,zeroConfirmed:false,lines}),"2020-01-01").status,"review_required");
 }
 assert.equal(classifyOnboarding(input,"2026-01-01").status,"review_required");
});
export const zeroInput = {
  schemaVersion: 1, legalForm: "sole_proprietor", taxRegime: "general", domesticDistribution: "yes",
  openingDate: "2025-01-01", hasExistingBooks: "no", operatedBeforeOpeningDate: "no",
  hadBusinessBeforeBooksStart: "no", zeroConfirmed: true, lines: [], accounts: [],
};
test("explicit no-input prepares zero without inventing journal lines", () => {
  const d = domain as unknown as { parseOnboarding: (v: unknown) => unknown; classifyOnboarding: (v: unknown, date: string) => {status: string;outcome: string;keys: string[]} };
  assert.equal(typeof d.parseOnboarding, "function");
  assert.deepEqual(d.classifyOnboarding(d.parseOnboarding(zeroInput), "2020-01-01"), {status:"collecting", outcome:"zero_no_journal", keys:[], reasons:[]});
});

test("bound semantic meaning rejects reclassification but permits display aliases",()=>{
 const check=(domain as unknown as {assertSemanticAccount:(key:string,value:unknown)=>void}).assertSemanticAccount;
 assert.equal(typeof check,"function");
 const cash={code:"MY_CASH",name:"내 현금",class:"asset",normalBalance:"debit",vatType:"none",partnerRequired:false,active:true};
 assert.doesNotThrow(()=>check("asset.cash",cash));
 for(const change of [{active:false},{class:"equity"},{normalBalance:"credit"},{vatType:"input"},{partnerRequired:true}])assert.throws(()=>check("asset.cash",{...cash,...change}),/계정/);
});
test("account binding IDs are opaque identifiers, not evidence references",()=>{
 const account={key:"asset.cash",accountId:"1234567890",consent:true,code:"FD_CASH",name:"현금"};
 assert.doesNotThrow(()=>parseOnboarding({...zeroInput,accounts:[account]}));
});
test("in-progress malformed money stays review-only instead of crashing browser classification",()=>{
 const input=parseOnboarding({...zeroInput,zeroConfirmed:false,lines:[line("cash"),line("owner_contribution")]});
 for(const amount of ["1.","abc","-2","", "1000000000000000000"]){input.lines[0].amount=amount;assert.equal(classifyOnboarding(input,"2020-01-01").status,"review_required");}
});
test("support matrix preserves B history and unsupported tax/legal/unknown classification",()=>{
 for(const patch of [{hasExistingBooks:"yes"},{hadBusinessBeforeBooksStart:"yes"},{operatedBeforeOpeningDate:"yes"}])assert.equal(classifyOnboarding(parseOnboarding({...zeroInput,...patch}),"2020-01-01").status,"migration_required");
 for(const patch of [{legalForm:"corporation"},{legalForm:"unknown"},{taxRegime:"simplified"},{taxRegime:"exempt"},{taxRegime:"mixed"},{taxRegime:"unknown"},{domesticDistribution:"no"},{domesticDistribution:"unknown"},{hasExistingBooks:"unknown"},{operatedBeforeOpeningDate:"unknown"},{hadBusinessBeforeBooksStart:"unknown"},{openingDate:null},{zeroConfirmed:false}])assert.equal(classifyOnboarding(parseOnboarding({...zeroInput,...patch}),"2020-01-01").status,"review_required");
});
test("bank borrowing and mixed explicit funding use exact integers including future draft dates",()=>{
 const lines=[line("cash","100000000000000001","2099-01-01"),line("bank","2","2099-01-01"),line("owner_contribution","100000000000000000","2099-01-01"),line("borrowing","3","2099-01-01")];
 const plan=classifyOnboarding(parseOnboarding({...zeroInput,zeroConfirmed:false,lines}),"2020-01-01");assert.equal(plan.outcome,"manual_draft");assert.deepEqual(plan.keys,["asset.cash","asset.bank","equity.owner_contribution","liability.borrowings"]);
});
test("strict versioned input rejects spoofing arbitrary JSON unsafe evidence and lossy amounts",()=>{
 for(const patch of [{schemaVersion:2},{role:"ADMIN"},{workspaceId:"foreign"},{unknown:"blob"},{zeroConfirmed:"true"},{openingDate:"2025-02-30"},{accounts:Array(5).fill({})},{lines:Array(31).fill({})}])assert.throws(()=>parseOnboarding({...zeroInput,...patch}));
 for(const amount of [123,"01","1.2","-1","1000000000000000000"]){assert.throws(()=>parseOnboarding({...zeroInput,lines:[{...line("cash"),amount}]}));}
 for(const evidenceReference of ["https://private.test/file","person@example.test","1234567890123","x".repeat(81),"a\nb"])assert.throws(()=>parseOnboarding({...zeroInput,lines:[{...line("cash"),evidenceReference}]}));
 const unknown=parseOnboarding({...zeroInput,zeroConfirmed:false,lines:[line("merchandise",null)]});assert.equal(unknown.lines[0].amount,null);assert.equal(classifyOnboarding(unknown,"2020-01-01").status,"review_required");
});
test("existing account aliases follow ordinary account validation, not evidence-reference filtering",()=>{
 assert.doesNotThrow(()=>parseOnboarding({...zeroInput,accounts:[{key:"asset.cash",accountId:"account-a",consent:true,code:"USER_CASH",name:"현금 @ 내부지점 "+"별칭".repeat(50)}]}));
});
test("onboarding has a pure domain boundary", () => {
  assert.ok(existsSync(new URL("./accounting-onboarding.ts", import.meta.url)), "missing onboarding domain module");
});
