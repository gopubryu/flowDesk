import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {ReconError,assertPartnerAccounts,compareFigures,compareRecon,internalFigures,monthRange,parseReconCsv,parseReconTables,resolveMapping,validateTargets,reconHeaders,type InternalGl,type InternalSub,type ReconTables} from "./accounting-recon-preview";
const B=(n:number|string)=>BigInt(n);
const enc=(s:string)=>new TextEncoder().encode(s);
const csv=(f:keyof typeof reconHeaders,...rows:string[])=>parseReconCsv(f,enc([reconHeaders[f].join(","),...rows].join("\n")));
const code=(fn:()=>unknown)=>{try{fn();}catch(e){return e instanceof ReconError?e.code:"OTHER";}return "NONE";};
const tables=(map:string[],gl:string[],sub:string[]):ReconTables=>({recon_map:csv("recon_map",...map),recon_gl:csv("recon_gl",...gl),recon_ar_ap:csv("recon_ar_ap",...sub)});
const fig=(o:number,d:number,c:number)=>internalFigures(B(o),B(d),B(c));
const gl=(id:string,f:ReturnType<typeof fig>,partnerRequired=false):InternalGl=>({accountId:id,code:id.toUpperCase(),name:id,active:true,partnerRequired,figures:f});

test("figures compare exactly per metric and flag equal-net turnover mismatch",()=>{
 assert.deepEqual(compareFigures(fig(0,10,5),fig(0,10,5)),[]);
 assert.deepEqual(compareFigures(fig(100,0,0),fig(90,0,0)),["OPENING_MISMATCH","CLOSING_MISMATCH"]);
 // net movement +5 on both sides but turnover differs
 assert.deepEqual(compareFigures(fig(0,10,5),fig(0,20,15)),["PERIOD_DEBIT_MISMATCH","PERIOD_CREDIT_MISMATCH","TURNOVER_MISMATCH"]);
 assert.ok(compareFigures(fig(0,1,0),fig(0,0,0)).includes("PERIOD_DEBIT_MISMATCH"));
 assert.equal(internalFigures(B("999999999999999999"),B(1),B(0)).closingNet,B("1000000000000000000"));
});
test("CSV parsing keeps blank distinct from true zero and rejects bad cells",()=>{
 assert.equal(code(()=>parseReconTables(tables(["account,A,a"],["A,,0,0,0,0,0"],[]))),"INVALID_AMOUNT");
 assert.equal(code(()=>csv("recon_gl","A,0,0,0,0,0,0,0")),"STRUCT");
 assert.equal(code(()=>parseReconTables(tables(["account,A,a"],["A,-1,0,0,0,0,0"],[]))),"INVALID_AMOUNT");
 assert.equal(code(()=>parseReconTables(tables(["account,A,a"],["A,1.5,0,0,0,0,0"],[]))),"INVALID_AMOUNT");
 assert.equal(code(()=>parseReconTables(tables(["account,A,a"],["A,5,5,0,0,0,0"],[]))),"BALANCE_BOTH_SIDES");
 assert.equal(code(()=>parseReconTables(tables(["account,A,a"],[" A,0,0,0,0,0,0"],[]))),"INVALID_KEY");
 assert.equal(code(()=>parseReconTables(tables(["account,A,a"],["A,0,0,0,0,0,0","A,0,0,0,0,0,0"],[]))),"DUP_ROW");
 assert.equal(code(()=>parseReconTables(tables(["account,A,a"],[],["A,P,0,0,0,0,0,0","A,P,0,0,0,0,0,0"]))),"DUP_ROW");
 assert.equal(code(()=>parseReconTables(tables(["bogus,A,a"],[],[]))),"INVALID_KIND");
 assert.equal(code(()=>parseReconTables(tables(["account,A,a","account,A,b"],[],[]))),"DUP_MAP_KEY");
 assert.equal(code(()=>parseReconCsv("recon_gl",new Uint8Array([0xff]))),"ENCODING");
 assert.equal(code(()=>parseReconCsv("recon_gl",enc("wrong\n"))),"STRUCT");
 assert.equal(code(()=>parseReconCsv("recon_gl",new Uint8Array(1024*1024+1))),"TOO_LARGE");
 const many=Array.from({length:5001},(_,i)=>`K${i},0,0,0,0,0,0`);
 assert.equal(code(()=>csv("recon_gl",...many)),"TOO_MANY_ROWS");
 assert.equal(csv("recon_gl",...many.slice(0,5000)).length,5000);
});
test("mapping is explicit: aliases to one target, unmapped keys and foreign IDs fail the whole preview",()=>{
 assert.equal(code(()=>resolveMapping(parseReconTables(tables(["account,A,a","account,B,a"],[],[])))),"ALIAS_DUPLICATE_TARGET");
 assert.equal(code(()=>resolveMapping(parseReconTables(tables(["account,A,a"],["Z,0,0,0,0,0,0"],[])))),"UNMAPPED_ACCOUNT_KEY");
 assert.equal(code(()=>resolveMapping(parseReconTables(tables(["account,A,a"],[],["A,P,0,0,0,0,0,0"])))),"UNMAPPED_PARTNER_KEY");
 // same text in account and partner namespaces is not an alias
 assert.doesNotThrow(()=>resolveMapping(parseReconTables(tables(["account,A,x","partner,A,x"],[],[]))));
 const p=parseReconTables(tables(["account,A,a","partner,P,v"],[],[]));
 assert.equal(code(()=>validateTargets(p,[],[{id:"v",code:"P",name:"p"}])),"UNKNOWN_ACCOUNT");
 assert.equal(code(()=>validateTargets(p,[{id:"a",code:"A",name:"a",active:true,partnerRequired:false}],[])),"UNKNOWN_VENDOR");
 // a code that matches but id does not is not linked by name/code
 assert.equal(code(()=>validateTargets(p,[{id:"other",code:"A",name:"a",active:true,partnerRequired:false}],[{id:"v",code:"P",name:"p"}])),"UNKNOWN_ACCOUNT");
});
test("partner rows only on partnerRequired accounts",()=>{
 const p=parseReconTables(tables(["account,A,a","partner,P,v"],[],["A,P,0,0,0,0,0,0"])),m=resolveMapping(p);
 const t=validateTargets(p,[{id:"a",code:"A",name:"a",active:true,partnerRequired:false}],[{id:"v",code:"P",name:"p"}]);
 assert.equal(code(()=>assertPartnerAccounts(p,m,t.accounts)),"NOT_PARTNER_ACCOUNT");
});
test("zero closing with opening or turnover is still compared; missing external row is detected; true zero is not missing",()=>{
 const m=resolveMapping(parseReconTables(tables(["account,A,a","account,B,b","account,C,c"],[],[])));
 const p=parseReconTables(tables(["account,A,a","account,B,b","account,C,c"],["B,0,0,0,0,0,0","C,0,0,0,0,0,0"],[]));
 const r=compareRecon({gl:[gl("a",fig(0,50,50)),gl("b",fig(0,0,0)),gl("c",fig(0,0,0)),gl("d",fig(7,0,0))],sub:[],externalGl:p.gl,externalSub:[],mapping:m});
 const by=Object.fromEntries(r.rows.map(x=>[x.accountId,x.codes]));
 assert.deepEqual(by.a,["MISSING_EXTERNAL"]);
 assert.deepEqual(by.d,["MISSING_EXTERNAL"]);
 assert.equal(by.b,undefined);assert.equal(by.c,undefined);
 assert.equal(r.matchedCount,2);assert.equal(r.unresolvedCount,2);
 const ext=parseReconTables(tables(["account,A,a"],["A,0,0,0,0,0,0"],[]));
 const mm=resolveMapping(ext);
 const r2=compareRecon({gl:[gl("a",fig(0,50,50))],sub:[],externalGl:ext.gl,externalSub:[],mapping:mm});
 assert.deepEqual(r2.rows[0].codes,["PERIOD_DEBIT_MISMATCH","PERIOD_CREDIT_MISMATCH","TURNOVER_MISMATCH"]);
});
test("external opening+debit-credit=closing equation is checked and external-only nonzero rows are reported",()=>{
 const t=tables(["account,A,a","account,Z,z"],["A,10,0,5,0,99,0","Z,0,0,0,0,3,0"],[]);
 const p=parseReconTables(t),m=resolveMapping(p);
 const r=compareRecon({gl:[gl("a",fig(10,5,0)),gl("z",fig(0,0,0))],sub:[],externalGl:p.gl,externalSub:[],mapping:m});
 const by=Object.fromEntries(r.rows.map(x=>[x.accountId,x.codes]));
 assert.ok(by.a.includes("EXTERNAL_EQUATION")&&by.a.includes("CLOSING_MISMATCH"));
 assert.ok(by.z.includes("EXTERNAL_EQUATION"));
});
test("AR/AP subledger rows compare per account+vendor and tie to GL on both sides",()=>{
 const t=tables(["account,AR,a","partner,P,v1","partner,Q,v2"],["AR,0,0,30,0,30,0"],["AR,P,0,0,10,0,10,0","AR,Q,0,0,20,0,20,0"]);
 const p=parseReconTables(t),m=resolveMapping(p);
 const sub:InternalSub[]=[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,10,0)},{accountId:"a",vendorId:"v2",vendorCode:"Q",vendorName:"q",figures:fig(0,20,0)}];
 const ok=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:p.gl,externalSub:p.sub,mapping:m});
 assert.deepEqual([ok.rows.length,ok.consistency.length,ok.matchedCount],[0,0,3]);
 // vendor swap with same account total
 const swap:InternalSub[]=[{...sub[0],figures:fig(0,20,0)},{...sub[1],figures:fig(0,10,0)}];
 const bad=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub:swap,externalGl:p.gl,externalSub:p.sub,mapping:m});
 assert.equal(bad.rows.length,2);
 // internal GL != sum of subledger
 const g=compareRecon({gl:[gl("a",fig(0,35,0),true)],sub,externalGl:p.gl,externalSub:p.sub,mapping:m});
 assert.ok(g.consistency.some(c=>c.side==="internal"&&c.code==="GL_SUB_MISMATCH"));
 // external side: subledger missing / GL missing / mismatch
 const noSub=parseReconTables(tables(["account,AR,a"],["AR,0,0,30,0,30,0"],[]));
 const rs=compareRecon({gl:[gl("a",fig(0,0,0),true)],sub:[],externalGl:noSub.gl,externalSub:[],mapping:resolveMapping(noSub)});
 assert.ok(rs.consistency.some(c=>c.code==="MISSING_SUBSIDIARY"));
 const noGl=parseReconTables(tables(["account,AR,a","partner,P,v1"],[],["AR,P,0,0,5,0,5,0"]));
 const rg=compareRecon({gl:[gl("a",fig(0,0,0),true)],sub:[],externalGl:[],externalSub:noGl.sub,mapping:resolveMapping(noGl)});
 assert.ok(rg.consistency.some(c=>c.code==="MISSING_GL"));
 const mis=parseReconTables(tables(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],["AR,P,0,0,10,0,10,0"]));
 const rm=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub:[sub[0]],externalGl:mis.gl,externalSub:mis.sub,mapping:resolveMapping(mis)});
 assert.ok(rm.consistency.some(c=>c.side==="external"&&c.code==="GL_SUB_MISMATCH"));
});
test("month range requires a completed month on or after books start",()=>{
 const now=new Date("2025-03-15T00:00:00Z");
 assert.deepEqual(monthRange("2025-01","2025-01-01",now),{monthStart:"2025-01-01",monthEnd:"2025-01-31"});
 assert.equal(monthRange("2024-02","2024-01-01",new Date("2025-01-01Z")).monthEnd,"2024-02-29");
 for(const bad of ["2025-1","2025-13","2024-12","2025-03","2025-04",202501,null])assert.equal(code(()=>monthRange(bad,"2025-01-15",now)),bad==="2024-12"||bad==="2025-03"||bad==="2025-04"?"MONTH_OUT_OF_RANGE":"INVALID_MONTH");
});
test("route and server keep S1 stateless, scoped and no-store",()=>{
 const route=readFileSync("app/api/accounting/recon-preview/route.ts","utf8"),server=readFileSync("lib/accounting-recon-preview-server.ts","utf8"),all=route+server;
 assert.match(route,/export async function POST/);assert.doesNotMatch(route,/export async function (GET|PUT|PATCH|DELETE)/);
 assert.match(route,/WorkspaceRole\.ADMIN,WorkspaceRole\.OPERATOR/);assert.match(route,/no-store/);
 assert.match(server,/withLedgerSnapshot/);assert.match(server,/s.status='locked'/);assert.match(server,/e\.status='posted'/);
 assert.doesNotMatch(all,/\.(create|update|upsert|delete|deleteMany|createMany|updateMany)\(|\$executeRaw|INSERT |UPDATE |DELETE /);
 assert.match(server,/taxReviewStatus:"not_reviewed"/);assert.match(server,/openingCompleteness:"not_verified"/);
 assert.doesNotMatch(all,/taxReviewCount/);
 assert.doesNotMatch(readFileSync("app/finance/page.tsx","utf8").toString(),/recon-preview/);
});
test("UI states the product-standard format and does not claim completion",()=>{
 const ui=readFileSync("app/accounting/recon/page.tsx","utf8");
 assert.match(ui,/제품 표준 CSV 형식만 지원/);assert.match(ui,/대사 완료·세무 인증이 아닙니다/);assert.doesNotMatch(ui,/taxReviewCount/);
});
