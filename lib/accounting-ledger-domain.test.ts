import test from "node:test";
import assert from "node:assert/strict";
import {balances,parseLedgerQuery,fiscalDates,encodeLedgerCursor,decodeLedgerCursor} from "./accounting-ledger-domain";
test("ledger separates signed net, debit/credit balances and normal direction without Number",()=>{
 assert.deepEqual(balances("1000","500","1700","debit"),{openingNet:"1000",periodDebit:"500",periodCredit:"1700",closingNet:"-200",debitBalance:"0",creditBalance:"200",normalSignedBalance:"-200"});
 assert.equal(balances("-1000","0","300","credit").normalSignedBalance,"1300");
 assert.equal(balances("100000000000000001","100000000000000001","0","debit").closingNet,"200000000000000002");
 assert.equal(balances("0","0","0","debit").closingNet,"0");
});
test("ledger query enforces real UTC days, inclusive366, limits and supported filters",()=>{
 const query=(s:string,kind:"journal"|"general"|"trial-balance"="journal")=>parseLedgerQuery(new URLSearchParams(s),kind,"2020-01-01",new Date("2026-01-01T00:00:00Z"));
 assert.equal(query("from=2024-01-01&to=2024-12-31").limit,100);assert.equal(query("from=2024-01-01&to=2024-01-01&limit=200").limit,200);
 for(const s of ["from=2024-01-01&to=2025-01-01","from=2024-02-30&to=2024-03-01","from=2019-12-31&to=2020-01-01","from=2026-01-01&to=2026-01-02","from=2025-02-02&to=2025-02-01","from=2025-01-01&to=2025-02-01&limit=201","from=2025-01-01&to=2025-02-01&status=draft","from=2025-01-01&to=2025-02-01&vendorId=x","from=2025-01-01&to=2025-02-01&from=2025-01-02"])assert.throws(()=>query(s));
 assert.throws(()=>query("from=2025-01-01&to=2025-02-01","general"));assert.equal(query("from=2025-01-01&to=2025-02-01&includeZero=true","trial-balance").includeZero,true);
});
test("fiscal dates use actual day not month-first label",()=>{
 assert.deepEqual(fiscalDates("2025-04-14",4,15),{start:"2024-04-15",end:"2025-04-14"});assert.deepEqual(fiscalDates("2025-04-15",4,15),{start:"2025-04-15",end:"2026-04-14"});
});
test("ledger cursor rejects changed scope and malformed tokens",()=>{
 const q=parseLedgerQuery(new URLSearchParams("from=2025-01-01&to=2025-02-01"),"journal","2020-01-01",new Date("2026-01-01"));const version="a".repeat(64),key=["2025-01-02","entry-a","0","line-a"],cursor=encodeLedgerCursor("workspace-a",q,version,key);
 assert.deepEqual(decodeLedgerCursor(cursor,"workspace-a",q,version),key);assert.throws(()=>decodeLedgerCursor(cursor,"workspace-b",q,version));assert.throws(()=>decodeLedgerCursor(cursor,"workspace-a",q,"b".repeat(64)));assert.throws(()=>decodeLedgerCursor("bad!","workspace-a",q,version));
});
