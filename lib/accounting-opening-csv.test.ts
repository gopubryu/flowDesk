import assert from "node:assert/strict";
import test from "node:test";
import { headers, parseCsv, validateOpeningCsv, type OpeningTables } from "./accounting-opening-csv";
import { readOpeningUpload, REQUEST_LIMIT } from "./accounting-opening-upload";
const csv=(s:string)=>new TextEncoder().encode(s);
const books={booksStartDate:"2025-01-01",closed:false,accounts:[
 {id:"a",code:"AR",name:"Receivable",active:true,vatType:"none",partnerRequired:true},
 {id:"b",code:"BANK",name:"Bank",active:true,vatType:"none",partnerRequired:false},
],vendors:[{id:"p",code:"P",name:"Partner"},{id:"q",code:"Q",name:"Other"}]};
function tables():OpeningTables{return {
 accounts_map:[["X","external","AR","none"],["Y","external","BANK","none"]],
 opening_gl:[["X","0","10",""],["Y","10","0",""]],
 opening_ar_ap:[["P","external","X","0","15","2024-12-31"],["Q","external","X","5","0","2024-12-31"]],
};}
const validate=(t=tables(),date="2024-12-31",s=books)=>validateOpeningCsv(t,date,s);
test("strict CSV decodes BOM, escaped quotes, embedded newlines and blank records",()=>{
 assert.deepEqual(parseCsv("opening_gl",csv(`\ufeff${headers.opening_gl.join(",")}\r\n\r\nX,0,10,"a,""b""\r\nc"\r\n`)),[["X","0","10",'a,"b"\r\nc']]);
 for(const tail of ['X,0,10,a"b','X,0,10,"a"b','X,0,10,"a','X,0,10,a\rY','X,0,10','X,0,10,a\0']) assert.throws(()=>parseCsv("opening_gl",csv(headers.opening_gl.join(",")+"\n"+tail)),/CSV/);
 assert.throws(()=>parseCsv("opening_gl",new Uint8Array([255])),/UTF-8/);
 assert.throws(()=>parseCsv("opening_gl",csv(headers.opening_gl.join(",")+"\n"+"X,0,10,\n".repeat(5001))),/5,000/);
 assert.throws(()=>parseCsv("opening_gl",new Uint8Array(1048577)),/1 MiB/);
});
test("explicit reverse-direction balances reconcile by internal account net and replace GL summary",()=>{
 const out=validate();assert.equal(out.applicable,true);assert.equal(out.entryDate,"2025-01-01");
 assert.deepEqual(out.preview?.openingLines.map(x=>[x.accountId,x.vendorId,x.debit,x.credit]),[["a","p","0","15"],["a","q","5","0"],["b",null,"10","0"]]);
 assert.deepEqual(out.preview?.glTotals,{debit:"10",credit:"10"});assert.deepEqual(out.preview?.candidateTotals,{debit:"15",credit:"15"});
 assert.deepEqual(out.preview?.reconciliation.map(x=>[x.glDebit,x.glCredit,x.glNet,x.detailDebit,x.detailCredit,x.detailNet]),[["0","10","-10","5","15","-10"]]);
 assert.doesNotMatch(JSON.stringify(out),/external/);
});
test("invalid dates, closed month, invalid or mismatched details never return partial preview",()=>{
 for(const [date,code] of [["2025-01-01","ASOF_NOT_BEFORE_BOOKS"],["2024-12-30","DATE_GAP"],["2024-02-30","INVALID_DATE"]]) assert.ok(validate(tables(),date).errors.some(e=>e.code===code));
 assert.ok(validate(tables(),undefined,{...books,closed:true}).errors.some(e=>e.code==="PERIOD_CLOSED"));
 for(const [index,value,code] of [[0,"FOREIGN_SECRET","UNKNOWN_VENDOR"],[3,"1,000","INVALID_AMOUNT"],[4,"14","GL_SUB_MISMATCH"],[5,"2024-12-30","DATE_MISMATCH"]] as const){
  const t=tables();t.opening_ar_ap[0][index]=value;const o=validate(t);assert.equal(o.preview,null);assert.ok(o.errors.some(e=>e.code===code));assert.doesNotMatch(JSON.stringify(o),/FOREIGN_SECRET/);
 }
 const missing=tables();missing.opening_ar_ap=[];assert.ok(validate(missing).errors.some(e=>e.code==="GL_SUB_MISMATCH"));
 const empty=tables();empty.opening_gl=[];empty.opening_ar_ap=[];assert.ok(validate(empty).errors.some(e=>e.code==="CANDIDATE_COUNT"));
});
test("alias partner duplicates, VAT mismatch, aggregate precision and candidate row cap fail closed",()=>{
 const dup=tables();dup.accounts_map.push(["Z","alias","AR","none"]);dup.opening_ar_ap.push(["P","alias","Z","1","0","2024-12-31"]);assert.ok(validate(dup).errors.some(e=>e.code==="DUP_ROW"));
 const vat=tables();vat.accounts_map[1][3]="import_vat";assert.ok(validate(vat).errors.some(e=>e.code==="VAT_MISMATCH"));
 const huge=tables();huge.opening_gl=[["X","0","999999999999999999",""],["X","0","1",""],["Y","999999999999999999","0",""],["Y","1","0",""]];huge.opening_ar_ap=[["P","","X","0","999999999999999999","2024-12-31"],["Q","","X","0","1","2024-12-31"]];assert.ok(validate(huge).errors.some(e=>e.code==="CANDIDATE_PRECISION"));
 const many=tables();const vendors=Array.from({length:500},(_,i)=>({id:`id${i}`,code:`p${i}`,name:"Synthetic"}));many.opening_ar_ap=vendors.map(v=>[v.code,"","X","0","1","2024-12-31"]);many.opening_gl=[["X","0","500",""],["Y","500","0",""]];assert.ok(validate(many,undefined,{...books,vendors}).errors.some(e=>e.code==="CANDIDATE_COUNT"));
});
test("upload validates fields and file bytes; stream limit rejects absent or false content length",async()=>{
 const form=()=>{const f=new FormData();f.set("asOfDate","2024-12-31");for(const key of Object.keys(headers)) f.set(key,new Blob(["sample"]),`${key}.csv`);return f;};
 const req=(body:FormData)=>new Request("https://test.invalid",{method:"POST",body});
 assert.equal((await readOpeningUpload(req(form()))).files.opening_gl.byteLength,6);
 const extra=form();extra.append("asOfDate","2024-12-31");await assert.rejects(readOpeningUpload(req(extra)),/필드/);
 const missing=form();missing.delete("opening_gl");await assert.rejects(readOpeningUpload(req(missing)),/필드/);
 const huge=form();huge.set("opening_gl",new Blob([new Uint8Array(1048577)]),"file.csv");await assert.rejects(readOpeningUpload(req(huge)),/1 MiB/);
 for(const length of [undefined,"1"]){let cancelled=false;
  const stream=new ReadableStream<Uint8Array>({start(c){c.enqueue(new Uint8Array(REQUEST_LIMIT));c.enqueue(new Uint8Array(1));},cancel(){cancelled=true;}});
  const request=new Request("https://test.invalid",{method:"POST",body:stream,duplex:"half",headers:{"content-type":"multipart/form-data; boundary=test",...(length?{"content-length":length}:{})}} as RequestInit);
  await assert.rejects(readOpeningUpload(request),/요청 크기/);assert.equal(cancelled,true);
 }
});
