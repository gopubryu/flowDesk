import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {digest} from './accounting-opening-draft';

const input={workspaceId:'w1',openingSetId:'s1',expectedJournalEntryId:'j1',payloadDigest:'a'.repeat(64),reason:' reviewed ',evidenceRef:' Closing 2025 v1 ',reconciled:true,noUnresolvedDifferences:true};
const load=()=>import('./accounting-opening-lock');
test('lock requires and normalizes an explicit reconciliation, reason and reference',async()=>{
 const {parseOpeningLock}=await load();
 assert.deepEqual(parseOpeningLock(input),{...input,reason:'reviewed',evidenceRef:'Closing 2025 v1'});
 for(const change of [{reason:' '},{evidenceRef:' '},{evidenceRef:'x'.repeat(241)},{reconciled:false},{noUnresolvedDifferences:false},{noUnresolvedDifferences:undefined},{reconciled:'true'},{extra:true}])assert.throws(()=>parseOpeningLock({...input,...change}));
});
test('lock replay binds the original actor, entry, digest and normalized review',async()=>{
 const {parseOpeningLock,lockRequestDigest}=await load(), parsed=parseOpeningLock(input);
 assert.equal(lockRequestDigest('u1',parsed),lockRequestDigest('u1',parseOpeningLock({...input,reason:'reviewed'})));
 for(const k of ['workspaceId','openingSetId','expectedJournalEntryId','payloadDigest','reason','evidenceRef'] as const)assert.notEqual(lockRequestDigest('u1',parsed),lockRequestDigest('u1',{...parsed,[k]:'other'}));
 assert.notEqual(lockRequestDigest('u1',parsed),lockRequestDigest('u2',parsed));
});
test('lock matches exact ordered posted projection to a separately rehashed draft',async()=>{
 const {verifyLockJournal}=await load();
 const amount='999999999999999999', date=new Date('2025-01-01');
 const payload=[{accountId:'a',vendorId:null,debit:amount,credit:'0'},{accountId:'b',vendorId:'v',debit:'0',credit:amount}];
 const journal={entryDate:date,source:'opening',status:'posted',lines:payload.map((l,position)=>({...l,position}))};
 assert.doesNotThrow(()=>verifyLockJournal(payload,digest(payload),date,journal));
 for(const value of [{...journal,entryDate:new Date('2025-01-02')},{...journal,source:'manual'},{...journal,status:'draft'},{...journal,lines:journal.lines.slice(1)},...([{debit:'999999999999999998'},{vendorId:'bad'},{position:9},{accountId:'bad'}].map(change=>({...journal,lines:[{...journal.lines[0],...change},journal.lines[1]]})))])assert.throws(()=>verifyLockJournal(payload,digest(payload),date,value),/JOURNAL_DIVERGED/);
 assert.throws(()=>verifyLockJournal(payload,'x',date,journal),/PAYLOAD_CORRUPT/);
});
test('lock retries only transaction conflicts, exhausting at a bounded API conflict code',async()=>{
 const {retryOpeningLockTransaction}=await load();
 for(const conflict of [{code:'P2034'},{code:'P2010',meta:{code:'40001'}},{code:'P2010',meta:{code:'40P01'}}]){
  let attempts=0;
  assert.equal(await retryOpeningLockTransaction(async()=>{if(++attempts<3)throw conflict;return 'committed';}),'committed');
  assert.equal(attempts,3);
  attempts=0;
  await assert.rejects(retryOpeningLockTransaction(async()=>{attempts++;throw conflict;}),{message:'CONCURRENT_ACCOUNTING_CHANGE',status:409});
  assert.equal(attempts,3);
 }
 for(const error of [{code:'P2010',meta:{code:'23505'}},{code:'P2010',meta:{code:'P0001'}},{code:'40P01'}]){
  let attempts=0;await assert.rejects(retryOpeningLockTransaction(async()=>{attempts++;throw error;}),e=>e===error);assert.equal(attempts,1);
 }
});
test('lock route and display contract do not expose evidence via ledger',()=>{
 const ledger=readFileSync('lib/accounting-ledger-read.ts','utf8');
 assert.match(ledger,/"OpeningBalanceSet"/);
 assert.doesNotMatch(ledger,/evidenceRef|lockReason|lockRequestDigest/);
 assert.match(readFileSync('components/accounting/opening-csv-preview.tsx','utf8'),/기초잔액 잠금/);
 assert.match(readFileSync('app/api/accounting/opening-csv/lock/route.ts','utf8'),/export async function POST/);
});
