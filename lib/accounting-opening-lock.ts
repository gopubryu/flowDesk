import {AccountingError,object} from './accounting-domain';
import {digest,type DraftLine} from './accounting-opening-draft';
import {verifyOpeningPayload} from './accounting-opening-post';
import {isAccountingSerializationFailure} from './accounting-retry';

// Raw queries can surface PostgreSQL deadlock as P2010 instead of P2034.
// Keep that extra retry classification specific to the opening-lock transaction.
export async function retryOpeningLockTransaction<T>(work:()=>Promise<T>):Promise<T>{
 for(let attempt=1;;attempt++){
  try{return await work();}catch(error){
   const rawDeadlock=error!==null&&typeof error==='object'&&'code' in error&&error.code==='P2010'&&'meta' in error&&(error.meta as {code?:string}|null)?.code==='40P01';
   if(!rawDeadlock&&!isAccountingSerializationFailure(error))throw error;
   if(attempt===3)throw new AccountingError('CONCURRENT_ACCOUNTING_CHANGE',409);
  }
 }
}

export function parseOpeningLock(value:unknown){
 const v=object(value);
 const id=(x:unknown)=>typeof x==='string'&&x.length<=200&&x.length>0&&x.trim()===x&&!/[\u0000-\u001f\u007f]/u.test(x);
 const bounded=(x:unknown,max:number)=>typeof x==='string'&&x.trim().length<=max&&!/[\u0000-\u001f\u007f]/u.test(x.trim())?x.trim():'';
 const {workspaceId,openingSetId,expectedJournalEntryId,payloadDigest,reconciled,noUnresolvedDifferences}=v;
 const reason=bounded(v.reason,240),evidenceRef=bounded(v.evidenceRef,240);
 if(Object.keys(v).length!==8||typeof workspaceId!=='string'||typeof openingSetId!=='string'||typeof expectedJournalEntryId!=='string'||![workspaceId,openingSetId,expectedJournalEntryId].every(id)||typeof payloadDigest!=='string'||!/^[a-f0-9]{64}$/.test(payloadDigest)||!reason||!evidenceRef||reconciled!==true||noUnresolvedDifferences!==true)throw new AccountingError('INVALID_LOCK_CONFIRMATION');
 return {workspaceId,openingSetId,expectedJournalEntryId,payloadDigest,reason,evidenceRef,reconciled,noUnresolvedDifferences};
}
export type OpeningLockInput=ReturnType<typeof parseOpeningLock>;
export const lockRequestDigest=(actor:string,x:OpeningLockInput)=>digest(['opening-lock-v1',actor,x.workspaceId,x.openingSetId,x.expectedJournalEntryId,x.payloadDigest,x.reason,x.evidenceRef,x.reconciled,x.noUnresolvedDifferences]);
export function verifyLockJournal(payload:unknown,hash:string,entryDate:Date,journal:{entryDate:Date;source:string;status:string;lines:(DraftLine & {position:number})[]}|null){
 const lines=verifyOpeningPayload(payload,hash);
 if(!journal||journal.source!=='opening'||journal.status!=='posted'||journal.entryDate.getTime()!==entryDate.getTime()||journal.lines.length!==lines.length||lines.some((expected,i)=>{
  const actual=journal.lines[i];return actual.position!==i||actual.accountId!==expected.accountId||actual.vendorId!==expected.vendorId||actual.debit!==expected.debit||actual.credit!==expected.credit;
 }))throw new AccountingError('JOURNAL_DIVERGED',409);
}
