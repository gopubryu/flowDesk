import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {RECON_ROW_LIMIT} from "./accounting-recon-preview";
import {reconPreviewInSnapshot} from "./accounting-recon-preview-snapshot";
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
 // A missing external GL row (even with closing 0) is one unverifiable item, never a difference and never double counted.
 assert.deepEqual(r.unverifiable.map(u=>[u.accountId,u.code]),[["a","GL_NOT_PROVIDED"],["d","GL_NOT_PROVIDED"]]);
 assert.deepEqual(r.rows,[]);
 assert.equal(r.matchedCount,2);assert.equal(r.differenceCount,0);assert.equal(r.unverifiableCount,2);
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
 assert.ok(rs.unverifiable.some(u=>u.code==="DETAIL_NOT_PROVIDED"));assert.equal((rs.consistency as {code:string}[]).some(c=>c.code==="MISSING_SUBSIDIARY"),false);
 const noGl=parseReconTables(tables(["account,AR,a","partner,P,v1"],[],["AR,P,0,0,5,0,5,0"]));
 const rg=compareRecon({gl:[gl("a",fig(0,0,0),true)],sub:[],externalGl:[],externalSub:noGl.sub,mapping:resolveMapping(noGl)});
 assert.ok(rg.unverifiable.some(u=>u.code==="GL_NOT_PROVIDED"));assert.equal((rg.consistency as {code:string}[]).some(c=>c.code==="MISSING_GL"),false);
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
 const route=readFileSync("app/api/accounting/recon-preview/route.ts","utf8"),server=readFileSync("lib/accounting-recon-preview-server.ts","utf8")+readFileSync("lib/accounting-recon-preview-snapshot.ts","utf8"),all=route+server;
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

// ---- QA correction: contract (detail = partnerRequired account detail, not AR/AP completeness), cap, floor, order ----
const sc=(map:string[],g:string[],sb:string[])=>{const p=parseReconTables(tables(map,g,sb));return {p,m:resolveMapping(p)};};
test("missing external detail is unverifiable, never a zero amount mismatch",()=>{
 const {p,m}=sc(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],[]);
 const sub:InternalSub[]=[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,30,0)}];
 const r=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:p.gl,externalSub:[],mapping:m});
 assert.deepEqual(r.rows.filter(x=>x.scope==="partner"),[]);
 assert.deepEqual(r.unverifiable.map(u=>[u.accountId,u.code]),[["a","DETAIL_NOT_PROVIDED"]]);
 assert.deepEqual([r.differenceCount,r.unverifiableCount],[0,1]);
 const two=sc(["account,AR,a","partner,P,v1","partner,Q,v2"],["AR,0,0,30,0,30,0"],["AR,P,0,0,10,0,10,0"]);
 const sub2:InternalSub[]=[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,10,0)},{accountId:"a",vendorId:"v2",vendorCode:"Q",vendorName:"q",figures:fig(0,20,0)}];
 const r2=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub:sub2,externalGl:two.p.gl,externalSub:two.p.sub,mapping:two.m});
 assert.ok(r2.unverifiable.some(u=>u.code==="EXTERNAL_DETAIL_MISSING"&&u.vendorId==="v2"));
 assert.equal(r2.rows.some(x=>x.vendorId==="v2"),false);
 const z=sc(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],["AR,P,0,0,0,0,0,0"]);
 const r3=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:z.p.gl,externalSub:z.p.sub,mapping:z.m});
 assert.ok(r3.rows.some(x=>x.scope==="partner"&&x.codes.includes("PERIOD_DEBIT_MISMATCH")));
});
test("GL and detail link gaps are symmetric; all-zero on every side is normal",()=>{
 const noGl=sc(["account,AR,a","partner,P,v1"],[],["AR,P,0,0,0,0,0,0"]);
 const zeroAll=compareRecon({gl:[gl("a",fig(0,0,0),true)],sub:[],externalGl:[],externalSub:noGl.p.sub,mapping:noGl.m});
 assert.deepEqual([zeroAll.unverifiable.length,zeroAll.differenceCount],[0,0]);
 const activeGl=compareRecon({gl:[gl("a",fig(0,5,0),true)],sub:[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,5,0)}],externalGl:[],externalSub:noGl.p.sub,mapping:noGl.m});
 assert.ok(activeGl.unverifiable.some(u=>u.code==="GL_NOT_PROVIDED"));
 const zeroGlOnly=sc(["account,AR,a"],["AR,0,0,0,0,0,0"],[]);
 const z2=compareRecon({gl:[gl("a",fig(0,0,0),true)],sub:[],externalGl:zeroGlOnly.p.gl,externalSub:[],mapping:zeroGlOnly.m});
 assert.deepEqual([z2.unverifiable.length,z2.differenceCount],[0,0]);
});
test("internal partnerRequired lines without a vendor are internal-unassigned, not external missing and never reassigned",()=>{
 const {p,m}=sc(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],["AR,P,0,0,10,0,10,0"]);
 const sub:InternalSub[]=[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,10,0)},{accountId:"a",vendorId:null,vendorCode:null,vendorName:null,figures:fig(0,20,0)}];
 const r=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:p.gl,externalSub:p.sub,mapping:m});
 assert.deepEqual(r.unverifiable.filter(u=>u.code==="INTERNAL_PARTNER_UNASSIGNED").map(u=>[u.accountId,u.vendorId]),[["a",null]]);
 assert.equal(r.rows.some(x=>x.vendorId===null&&x.scope==="partner"),false);
 assert.equal(r.consistency.some(c=>c.side==="internal"),false);
});
test("comparison key cap counts unique GL+partner keys once and rejects beyond 5000",()=>{
 const make=(n:number)=>Array.from({length:n},(_,i)=>gl(`a${i}`,fig(0,1,0)));
 const empty=sc([],[],[]);
 assert.equal(RECON_ROW_LIMIT,5000);
 assert.doesNotThrow(()=>compareRecon({gl:make(5000),sub:[],externalGl:[],externalSub:[],mapping:empty.m}));
 assert.equal(code(()=>compareRecon({gl:make(5001),sub:[],externalGl:[],externalSub:[],mapping:empty.m})),"TOO_MANY_ACCOUNTS");
 const ids=Array.from({length:5000},(_,i)=>i),big=sc(ids.map(i=>`account,K${i},a${i}`),ids.map(i=>`K${i},0,0,1,0,1,0`),[]);
 assert.doesNotThrow(()=>compareRecon({gl:make(5000),sub:[],externalGl:big.p.gl,externalSub:[],mapping:big.m}));
 const sub=Array.from({length:2},(_,i):InternalSub=>({accountId:"a0",vendorId:`v${i}`,vendorCode:null,vendorName:null,figures:fig(0,1,0)}));
 assert.equal(code(()=>compareRecon({gl:make(4999),sub,externalGl:[],externalSub:[],mapping:empty.m})),"TOO_MANY_ACCOUNTS");
});
const hdr=(f:keyof typeof reconHeaders)=>enc(reconHeaders[f].join(",")+"\n");
function fakeTx(o:{gl?:unknown[];sub?:unknown[];nullSub?:unknown[];accounts?:unknown[];locked?:boolean}={}){
 const calls:{sql:string;values:unknown[]}[]=[];
 const tx={workspace:{findUniqueOrThrow:async()=>({booksStartDate:new Date("2025-01-01T00:00:00Z")})},glAccount:{findMany:async()=>o.accounts??[]},vendor:{findMany:async()=>[]},
  $queryRaw:async(q:{sql:string;values:unknown[]})=>{calls.push({sql:q.sql,values:q.values});
   if(q.sql.includes("OpeningBalanceSet"))return o.locked===false?[]:[{id:"s"}];
   if(/"vendorId" IS NULL/.test(q.sql))return o.nullSub??[];
   if(q.sql.includes('LEFT JOIN "Vendor"'))return /"vendorId" IS NOT NULL/.test(q.sql)?(o.sub??[]):[...(o.sub??[]),...(o.nullSub??[])];
   return o.gl??[];}};
 return {tx,calls};
}
const input=(yearMonth="2025-01")=>({yearMonth,files:{recon_map:hdr("recon_map"),recon_gl:hdr("recon_gl"),recon_ar_ap:hdr("recon_ar_ap")}});
const actor={workspaceId:"w",userId:"u"},now=new Date("2025-03-01T00:00:00Z");
const run=async(fn:()=>Promise<unknown>)=>{try{await fn();}catch(e){return e instanceof ReconError?`${e.code}:${e.status}`:"OTHER";}return "NONE";};
const glRow=(i:number)=>({accountId:`a${i}`,code:`C${i}`,name:`n${i}`,active:true,partnerRequired:false,od:"0",oc:"0",pd:"1",pc:"0"});
test("S1 eligibility is decided before the month; locked set must link a posted opening entry on books start",async()=>{
 const f=fakeTx({locked:false});
 assert.equal(await run(()=>reconPreviewInSnapshot(f.tx as never,actor,input("not-a-month"),now)),"NOT_ELIGIBLE:409");
 const g=fakeTx();
 assert.equal(await run(()=>reconPreviewInSnapshot(g.tx as never,actor,input("not-a-month"),now)),"INVALID_MONTH:400");
 const q=g.calls[0].sql;
 assert.match(q,/s\.status='locked'/);assert.match(q,/e\.status='posted'/);assert.match(q,/e\.source='opening'/);assert.match(q,/"entryDate"/);assert.match(q,/"asOfDate"\s*\+\s*1/);
});
test("S1 aggregate queries floor at books start, are bounded to cap+1 and refuse over-cap results without partial output",async()=>{
 const ok=fakeTx({gl:Array.from({length:5000},(_,i)=>glRow(i))});
 const r=await reconPreviewInSnapshot(ok.tx as never,actor,input(),now);
 assert.deepEqual([r.differenceCount,r.unverifiableCount,r.truncated],[0,5000,false]);
 const agg=ok.calls.filter(c=>!c.sql.includes("OpeningBalanceSet"));
 assert.equal(agg.length,3);
 for(const c of agg){assert.match(c.sql,/e\."entryDate">=(\$\d+|\?)::date/);assert.ok(c.values.includes("2025-01-01"));}
 for(const c of agg.filter(x=>!/"vendorId" IS NULL/.test(x.sql))){assert.match(c.sql,/LIMIT\s+(\$\d+|\?)/);assert.ok(c.values.includes(5001));}
 const over=fakeTx({gl:Array.from({length:5001},(_,i)=>glRow(i))});
 assert.equal(await run(()=>reconPreviewInSnapshot(over.tx as never,actor,input(),now)),"TOO_MANY_ACCOUNTS:400");
 const overSub=fakeTx({sub:Array.from({length:5001},(_,i)=>({...glRow(i),partnerRequired:true,vendorId:`v${i}`,vendorCode:null,vendorName:null}))});
 assert.equal(await run(()=>reconPreviewInSnapshot(overSub.tx as never,actor,input(),now)),"TOO_MANY_ACCOUNTS:400");
});
test("UI is a partnerRequired-account detail comparison with compatible file token, no stale result, target month and entry link",()=>{
 const ui=readFileSync("app/accounting/recon/page.tsx","utf8"),home=readFileSync("app/accounting/page.tsx","utf8");
 assert.doesNotMatch(ui,/외부 AR\/AP|>AR\/AP</);assert.match(ui,/거래처 필수 계정 상세/);assert.match(ui,/호환/);assert.match(ui,/AR\/AP 완전성/);
 assert.match(ui,/onChange=\{/);assert.match(ui,/setResult\(null\)/);assert.match(ui,/data-testid="recon-target-month"/);
 assert.match(ui,/검증불가/);assert.match(ui,/\/accounting\/start/);
 assert.doesNotMatch(ui,/전체 일치|검증 완료/);
 assert.match(home,/href="\/accounting\/recon"/);
});
test("CI wires the S1 browser E2E, the raised runtime guard and the named recon scenario guard",()=>{
 const ci=readFileSync(".github/workflows/integration-tests.yml","utf8");
 for(const v of ["scripts/accounting-recon-ui-e2e.ts","-lt 109","recon_passed","recon preview","set -o pipefail"])assert.ok(ci.includes(v),v);
 const runtime=readFileSync("lib/accounting-recon-preview-runtime.integration.ts","utf8");
 assert.equal([...runtime.matchAll(/^test\("recon preview /gm)].length,8);
 assert.match(readFileSync("lib/runtime-api.integration.ts","utf8"),/accounting-recon-preview-runtime/);
});

test("external GL missing next to external detail is classified once as unverifiable",()=>{
 const {p,m}=sc(["account,AR,a","partner,P,v1"],[],["AR,P,0,0,30,0,30,0"]);
 const sub:InternalSub[]=[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,30,0)}];
 const r=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:p.gl,externalSub:p.sub,mapping:m});
 assert.deepEqual(r.unverifiable.map(u=>[u.accountId,u.code]),[["a","GL_NOT_PROVIDED"]]);
 assert.deepEqual([r.differenceCount,r.unverifiableCount,r.rows.length],[0,1,1].map((x,i)=>i===2?0:x));
 const none=sc(["account,AR,a"],[],[]);
 const r2=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub:[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,30,0)}],externalGl:none.p.gl,externalSub:[],mapping:none.m});
 assert.deepEqual(r2.unverifiable.map(u=>u.code).sort(),["DETAIL_NOT_PROVIDED","GL_NOT_PROVIDED"]);assert.equal(r2.differenceCount,0);
});
test("internal unassigned lines make the affected vendor pair unverifiable; independent differences keep their origin",()=>{
 // internal GL 30 = unassigned 30; external GL 30 and external vendor P 30: nothing proves P is wrong.
 const {p,m}=sc(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],["AR,P,0,0,30,0,30,0"]);
 const sub:InternalSub[]=[{accountId:"a",vendorId:null,vendorCode:null,vendorName:null,figures:fig(0,30,0)}];
 const r=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:p.gl,externalSub:p.sub,mapping:m});
 assert.deepEqual(r.rows,[]);assert.equal(r.differenceCount,0);
 assert.deepEqual(r.unverifiable.map(u=>[u.code,u.vendorId]),[["INTERNAL_PARTNER_UNASSIGNED",null]]);
 assert.deepEqual(r.unverifiable[0].partners?.map(x=>x.vendorId),["v1"]);assert.equal(r.unverifiableCount,1);
 assert.equal(r.unverifiable.some(u=>u.code==="GL_NOT_PROVIDED"),false);
 // no allocation: the unassigned line is never copied onto the vendor row
 assert.equal(r.matchedCount,1);
 // a separately provable GL difference stays a difference with its external origin
 const bad=sc(["account,AR,a","partner,P,v1"],["AR,0,0,31,0,31,0"],["AR,P,0,0,30,0,30,0"]);
 const r2=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:bad.p.gl,externalSub:bad.p.sub,mapping:bad.m});
 assert.deepEqual(r2.rows.filter(x=>x.scope==="gl").map(x=>x.codes.includes("PERIOD_DEBIT_MISMATCH")),[true]);
 assert.ok(r2.consistency.some(c=>c.side==="external"&&c.code==="GL_SUB_MISMATCH"));
 // a vendor pair outside any unassigned account is still compared normally
 const plain=sc(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],["AR,P,0,0,29,0,29,0"]);
 const r3=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub:[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,30,0)}],externalGl:plain.p.gl,externalSub:plain.p.sub,mapping:plain.m});
 assert.ok(r3.rows.some(x=>x.scope==="partner"&&x.codes.includes("PERIOD_DEBIT_MISMATCH")));
});
test("SQL groups are limited to comparison-relevant groups, ordered, and the sentinel is never silently dropped",async()=>{
 const g=fakeTx();await reconPreviewInSnapshot(g.tx as never,actor,input(),now);
 const agg=g.calls.filter(c=>!c.sql.includes("OpeningBalanceSet"));
 assert.equal(agg.length,3);
 for(const c of agg){assert.match(c.sql,/HAVING/);assert.match(c.sql,/<>/);assert.match(c.sql,/ORDER BY/);}
 // the null-vendor diagnostic read is separate and carries no cap; the two comparison-key reads keep the cap+1 sentinel
 assert.equal(agg.filter(c=>/LIMIT/.test(c.sql)).length,2);
 assert.equal(agg.filter(c=>/"vendorId" IS NULL/.test(c.sql)).length,1);
 // exactly cap rows pass, cap+1 rows (the sentinel) fail the whole request, in either aggregate
 const edge=fakeTx({gl:Array.from({length:5000},(_,i)=>glRow(i))});
 await reconPreviewInSnapshot(edge.tx as never,actor,input(),now);
 assert.equal(await run(()=>reconPreviewInSnapshot(fakeTx({gl:Array.from({length:5001},(_,i)=>glRow(i))}).tx as never,actor,input(),now)),"TOO_MANY_ACCOUNTS:400");
});
test("the product wrapper keeps the read-only RepeatableRead snapshot and the S1 hook is test-only",()=>{
 const srv=readFileSync("lib/accounting-recon-preview-server.ts","utf8"),ledger=readFileSync("lib/accounting-ledger-read.ts","utf8"),route=readFileSync("app/api/accounting/recon-preview/route.ts","utf8");
 assert.match(srv,/withLedgerSnapshot\(actor/);assert.match(ledger,/SET TRANSACTION READ ONLY/);assert.match(ledger,/RepeatableRead/);
 assert.doesNotMatch(route,/hooks|afterGl/);
});
test("UI invalidates earlier requests on change and resubmit and guards every state update",()=>{
 const ui=readFileSync("app/accounting/recon/page.tsx","utf8");
 assert.match(ui,/generation\.current\+\+/);assert.match(ui,/controller\.current\?\.abort\(\)/);assert.match(ui,/signal:abort\.signal/);
 assert.match(ui,/const clear=\(\)=>\{invalidate\(\);setResult\(null\);setBusy\(false\);\}/);
 // every setState inside submit sits behind a current() check, including after fetch, after json(), in catch and in finally
 const body=ui.slice(ui.indexOf("async function submit"),ui.indexOf("const reason"));
 assert.match(body,/const r=await fetch[^\n]*\n?[^\n]*if\(!current\(\)\)return;/);
 assert.match(body,/const body=await r\.json\(\);if\(!current\(\)\)return;/);
 assert.match(body,/catch\{if\(current\(\)\)setResult/);assert.match(body,/finally\{if\(current\(\)\)\{setBusy\(false\)/);
 const sets=[...body.matchAll(/set(?:Result|Busy)\(/g)].length;
 assert.equal(sets,5);
});

test("one unassigned diagnosis per account lists the affected vendors and names its count units",()=>{
 const {p,m}=sc(["account,AR,a","partner,P,v1","partner,Q,v2"],["AR,0,0,30,0,30,0"],["AR,P,0,0,15,0,15,0","AR,Q,0,0,15,0,15,0"]);
 const sub:InternalSub[]=[{accountId:"a",vendorId:null,vendorCode:null,vendorName:null,figures:fig(0,30,0)}];
 const r=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:p.gl,externalSub:p.sub,mapping:m});
 assert.deepEqual(r.unverifiable.map(u=>[u.code,u.accountId,u.vendorId]),[["INTERNAL_PARTNER_UNASSIGNED","a",null]]);
 assert.deepEqual(r.unverifiable[0].partners?.map(x=>x.vendorId),["v1","v2"]);
 assert.deepEqual([r.differenceCount,r.unverifiableCount,r.rows.length],[0,1,0]);
 assert.deepEqual(r.countUnits,{matchedCount:"비교키 일치 수",differenceCount:"금액·등식 차이 항목 수",unverifiableCount:"자료누락·미지정 진단 수"});
});
test("external equation failure stays independent while the unprovable internal amount is null, never 0",()=>{
 const {p,m}=sc(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],["AR,P,0,0,30,0,29,0"]);
 const sub:InternalSub[]=[{accountId:"a",vendorId:null,vendorCode:null,vendorName:null,figures:fig(0,30,0)}];
 const r=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:p.gl,externalSub:p.sub,mapping:m});
 const rows=r.rows.filter(x=>x.scope==="partner");
 assert.equal(rows.length,1);assert.deepEqual(rows[0].codes,["EXTERNAL_EQUATION"]);
 assert.equal(rows[0].internal,null);assert.notEqual(rows[0].external,null);
 assert.equal(r.unverifiable.filter(u=>u.code==="INTERNAL_PARTNER_UNASSIGNED").length,1);
});
test("null-vendor activity groups are read separately and never count against the vendor-key cap (2501 keys, 5002 raw groups)",async()=>{
 const mk=(i:number)=>({accountId:`a${i}`,code:`C${i}`,name:`n${i}`,active:true,partnerRequired:true});
 const assigned=(i:number)=>({...mk(i),vendorId:"v",vendorCode:"V",vendorName:"v",od:"1",oc:"0",pd:"0",pc:"0"});
 const unassigned=(i:number)=>({...mk(i),od:"0",oc:"1",pd:"0",pc:"0"});
 const accs=(k:number)=>Array.from({length:k},(_,i)=>({id:`a${i}`,code:`C${i}`,name:`n${i}`,active:true,partnerRequired:true}));
 const rng=(k:number)=>Array.from({length:k},(_,i)=>i);
 const ok=fakeTx({accounts:accs(2501),sub:rng(2501).map(assigned),nullSub:rng(2501).map(unassigned)});
 const r=await reconPreviewInSnapshot(ok.tx as never,actor,input(),now);
 assert.deepEqual([r.differenceCount,r.unverifiableCount,r.truncated,r.rows.length],[0,5002,false,0]);
 // exactly 5000 unique vendor keys next to 5000 null groups is accepted; 5001 vendor keys are refused by the sentinel for the whole request
 const edge=fakeTx({accounts:accs(5000),sub:rng(5000).map(assigned),nullSub:rng(5000).map(unassigned)});
 assert.equal((await reconPreviewInSnapshot(edge.tx as never,actor,input(),now)).truncated,false);
 assert.equal(await run(()=>reconPreviewInSnapshot(fakeTx({accounts:accs(5001),sub:rng(5001).map(assigned)}).tx as never,actor,input(),now)),"TOO_MANY_ACCOUNTS:400");
});
test("UI names the three count units, shows unknown internal amounts and lists the affected vendors",()=>{
 const ui=readFileSync("app/accounting/recon/page.tsx","utf8");
 for(const v of ["비교키 일치","금액·등식 차이 항목","자료누락·미지정 진단","미확인","partners","recon-error"])assert.ok(ui.includes(v),v);
 assert.ok(ui.includes("금액이 같아도 비교키 일치로 세지 않습니다"));
});
test("E2E races use one matcher reference for route/unroute, explicit upstream/delivery/page barriers and no frame-based settling",()=>{
 const e=readFileSync("scripts/accounting-recon-ui-e2e.ts","utf8");
 assert.match(e,/page\.unroute\(matcher,handler\)/);
 // error assertions are scoped to the error region: a page-wide alert/status role also matches the Next.js route announcer
 assert.doesNotMatch(e,/page\.getByRole\("(alert|status)"\)/);assert.match(e,/getByTestId\("recon-error"\);await expect\(x\)\.toHaveAttribute\("role","alert"\)/);assert.doesNotMatch(e,/unroute\(\(\)\s*=>/);assert.doesNotMatch(e,/requestAnimationFrame/);
 for(const v of ["await route.fetch()","delivered","jsonDone","fetchDone","ignoreAbort","gate","route.abort"])assert.ok(e.includes(v),v);
});

test("a vendor pair that equals the external figure in an account with unassigned activity is not a match: it joins the account diagnosis",()=>{
 // internal GL 30 = P 20 + unassigned 10; external GL 30 and external P 20. The 10 may belong to P, so equality is not proven.
 const {p,m}=sc(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],["AR,P,0,0,20,0,20,0"]);
 const sub:InternalSub[]=[{accountId:"a",vendorId:"v1",vendorCode:"P",vendorName:"p",figures:fig(0,20,0)},{accountId:"a",vendorId:null,vendorCode:null,vendorName:null,figures:fig(0,10,0)}];
 const r=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:p.gl,externalSub:p.sub,mapping:m});
 assert.equal(r.matchedCount,1,"only the GL key is a proven match");
 // the only difference is the independent external integrity one (external GL 30 vs its own detail 20); no vendor row is produced
 assert.deepEqual(r.rows,[]);assert.deepEqual(r.consistency.map(c=>[c.side,c.code]),[["external","GL_SUB_MISMATCH"]]);assert.equal(r.differenceCount,1);
 const un=r.unverifiable.filter(u=>u.code==="INTERNAL_PARTNER_UNASSIGNED");
 assert.equal(un.length,1);assert.deepEqual(un[0].partners?.map(x=>x.vendorId),["v1"]);
 // same rule for a differing pair: diagnosis partner, neither matched nor difference
 const d=sc(["account,AR,a","partner,P,v1"],["AR,0,0,30,0,30,0"],["AR,P,0,0,25,0,25,0"]);
 const r2=compareRecon({gl:[gl("a",fig(0,30,0),true)],sub,externalGl:d.p.gl,externalSub:d.p.sub,mapping:d.m});
 assert.deepEqual([r2.matchedCount,r2.rows.length,r2.unverifiableCount],[1,0,1]);assert.deepEqual(r2.consistency.map(c=>c.side),["external"]);
 assert.deepEqual(r2.unverifiable[0].partners?.map(x=>x.vendorId),["v1"]);
 // an account without unassigned activity keeps the normal vendor match
 const r3=compareRecon({gl:[gl("a",fig(0,20,0),true)],sub:[sub[0]],externalGl:sc(["account,AR,a","partner,P,v1"],["AR,0,0,20,0,20,0"],[]).p.gl,externalSub:p.sub,mapping:m});
 assert.deepEqual([r3.matchedCount,r3.differenceCount,r3.unverifiableCount],[2,0,0]);
});
test("the over-cap message names the real unit: 5,000 comparison keys",()=>{
 const e=new ReconError("TOO_MANY_ACCOUNTS");
 assert.match(e.message,/비교 키 5,000개/);assert.doesNotMatch(e.message,/5,000행/);
});

test("every PG ledger evidence query starts on or after the books start in force for its scenario",()=>{
 const src=readFileSync("lib/accounting-recon-preview-runtime.integration.ts","utf8");
 const blocks=src.split(/\ntest\(/).slice(1);
 let calls=0;
 for(const b of blocks){
  const starts=[...b.matchAll(/booksStartDate:new Date\("(\d{4}-\d{2}-\d{2})"\)/g)].map(m=>m[1]);
  const books=starts.length?starts[starts.length-1]:(/\bseed\(c,/.test(b)?"2025-01-01":null);
  for(const m of b.matchAll(/c\.ledger\(("(\d{4}-\d{2}-\d{2})")?\)/g)){
   calls++;assert.ok(books,"ledger used without a known books start");
   const from=m[2]??"2025-01-01";assert.ok(from>=books!,`ledger from ${from} precedes books start ${books}`);
  }
 }
 assert.equal(calls,4);
});
