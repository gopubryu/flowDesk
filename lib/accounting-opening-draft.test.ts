import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {candidateTotals, digest, draftConfirmation, draftMetadata} from "./accounting-opening-draft";
test("canonical draft SHA-256 sorts nested keys without reordering lines or coercing money",()=>{
 const debit="999999999999999999",credit="999999999999999998";
 const a={z:[{debit,id:"a"},{id:"b",credit}],a:null} as const;
 const b={a:null,z:[{id:"a",debit},{credit,id:"b"}]} as const;
 const canonical='{"a":null,"z":[{"debit":"999999999999999999","id":"a"},{"credit":"999999999999999998","id":"b"}]}';
 const expected=createHash("sha256").update(canonical).digest("hex");
 assert.equal(digest(a),expected);
 assert.equal(digest(b),expected);
 assert.notEqual(digest({...a,z:[...a.z].reverse()}),expected);
 assert.notEqual(digest({...a,z:[{debit:credit,id:"a"},a.z[1]]}),expected);
 assert.notEqual(digest({...a,z:[{debit:Number(debit),id:"a"},a.z[1]]}),expected);
});
const line={accountId:"acct",vendorId:null,debit:"999999999999999999",credit:"0"};
test("draft sums legal 18-digit lines beyond numeric(18,0) exactly",()=>{
 assert.deepEqual(candidateTotals([line,line,{...line,debit:"0",credit:line.debit},{...line,debit:"0",credit:line.debit}]),{debit:"1999999999999999998",credit:"1999999999999999998"});
});
test("save requires one canonical preview digest and an explicit bounded revision",()=>{
 const valid="a".repeat(64);
 assert.deepEqual(draftMetadata(valid,"0"),{previewDigest:valid,expectedRevision:0});
 for(const [digest,rev] of [[null,"0"],[valid,null],[valid,"-1"],[valid,"01"],[valid,"2147483647"],[valid.toUpperCase(),"2"]] as const)assert.throws(()=>draftMetadata(digest,rev));
});
test("confirmation is scoped and binds uploaded bytes, date, mapping snapshot and candidate",()=>{
 const args=["ws","2024-12-31","source","snapshot","payload"] as const;
 const d=draftConfirmation(...args);assert.match(d,/^[a-f0-9]{64}$/);
 args.forEach((_,i)=>{const changed=[...args] as Parameters<typeof draftConfirmation>;changed[i]+="changed";assert.notEqual(draftConfirmation(...changed),d);});
});
test("draft slice is additive, exposes GET/POST only, and owns an isolated upgrade and browser gate",()=>{
 const text=(p:string)=>readFileSync(new URL(`../${p}`,import.meta.url),"utf8");
 const route=text("app/api/accounting/opening-csv/draft/route.ts");
 assert.deepEqual([...route.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\(/g)].map(x=>x[1]),["GET","POST"]);
 assert.match(text("prisma/schema.prisma"),/model OpeningCsvDraft\s*\{\s*workspaceId\s+String\s+@id/);
 const ci=text(".github/workflows/integration-tests.yml");for(const v of ["accounting-opening-draft-upgrade.ts","0152d7639efcdb337a416991feb551c722ee3f9a","-lt 108"])assert.ok(ci.includes(v),v);
 assert.match(text("scripts/accounting-opening-ui-e2e.ts"),/잠정 초안 저장/);
});
test("draft GET adds explicit lock fields that save responses lack, and runtime comparisons state them exactly",()=>{
 const text=(p:string)=>readFileSync(new URL(`../${p}`,import.meta.url),"utf8");
 const server=text("lib/accounting-opening-draft-server.ts"),runtime=text("lib/accounting-opening-runtime.integration.ts");
 assert.match(server,/openingSetId:row\.openingSetId,openingStatus:row\.openingStatus,canClose:grant\?\.canClose===true/);
 assert.match(server,/return view\(tx,a,s,\{revision,asOfDate/);
 assert.match(runtime,/const getView=\(saved:Record<string,unknown>,canClose=false\)=>\(\{\.\.\.saved,openingSetId:null,openingStatus:null,canClose\}\)/);
 for(const exact of ["assert.deepEqual(await json(await d.get(),200),getView(first))","assert.deepEqual(await json(await d.get(),200),getView(saved))","getView(saved),`${fixture.label}: restored fixture`"])assert.ok(runtime.includes(exact),exact);
 assert.ok(!runtime.includes("assert.deepEqual(await json(await d.get(),200),first)")&&!runtime.includes("assert.deepEqual(await json(await d.get(),200),saved)"));
});
