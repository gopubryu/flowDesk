import {Prisma} from '@prisma/client';
import {prisma} from './prisma';
import {ForbiddenError} from './workspace-auth';
import {AccountingError} from './accounting-domain';
import {DraftError} from './accounting-opening-draft-server';
import {serializeAccountingWrite} from './accounting-write-gate';
import {isAccountingSerializationFailure,retryAccountingTransaction} from './accounting-retry';
import {lockRequestDigest,verifyLockJournal,type OpeningLockInput} from './accounting-opening-lock';
import type {AccountingActor} from './accounting-server';

export async function lockOpeningBalance(actor:AccountingActor,input:OpeningLockInput){
 const {workspaceId,userId}=actor;
 const {openingSetId,expectedJournalEntryId,payloadDigest,reason,evidenceRef}=input;
 const requestDigest=lockRequestDigest(userId,input);
 try{return await retryAccountingTransaction(()=>prisma.$transaction(async tx=>{
  await serializeAccountingWrite(tx,workspaceId);
  // Row locks also order revocations that do not take the Workspace gate.
  // In Serializable, a concurrent committed row change forces a whole retry.
  const [member]=await tx.$queryRaw<{role:string;isActive:boolean}[]>`SELECT role,"isActive" FROM "WorkspaceMember" WHERE "workspaceId"=${workspaceId} AND "userId"=${userId} FOR SHARE`;
  if(!member?.isActive||(member.role!=='ADMIN'&&member.role!=='OPERATOR'))throw new ForbiddenError();
  const [grant]=await tx.$queryRaw<{canClose:boolean}[]>`SELECT "canClose" FROM "AccountingGrant" WHERE "workspaceId"=${workspaceId} AND "userId"=${userId} FOR SHARE`;
  if(grant?.canClose!==true)throw new DraftError('LOCK_FORBIDDEN',403);
  const [set]=await tx.$queryRaw<{asOfDate:Date;status:string;journalEntryId:string;lockedAt:Date|null;lockedBy:string|null;lockRequestDigest:string|null}[]>`SELECT "asOfDate",status,"journalEntryId","lockedAt","lockedBy","lockRequestDigest" FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} AND id=${openingSetId} FOR UPDATE`;
  if(!set)throw new DraftError('LOCK_SET_NOT_FOUND',404);
  if(set.journalEntryId!==expectedJournalEntryId)throw new DraftError('LOCK_CONFLICT');
  const result=(lockedAt:Date)=>({openingSetId,journalEntryId:set.journalEntryId,status:'locked' as const,lockedAt:lockedAt.toISOString()});
  if(set.status==='locked'){
   if(set.lockedBy===userId&&set.lockRequestDigest===requestDigest&&set.lockedAt)return result(set.lockedAt);
   throw new DraftError('LOCK_CONFLICT');
  }
  if(set.status!=='tentative')throw new DraftError('LOCK_CONFLICT');
  const [draft]=await tx.$queryRaw<{asOfDate:Date;entryDate:Date;payload:unknown;payloadDigest:string;lineCount:number;debitTotal:Prisma.Decimal;creditTotal:Prisma.Decimal}[]>`SELECT "asOfDate","entryDate",payload,"payloadDigest","lineCount","debitTotal","creditTotal" FROM "OpeningCsvDraft" WHERE "workspaceId"=${workspaceId} AND "openingSetId"=${openingSetId}`;
  if(!draft||draft.payloadDigest!==payloadDigest)throw new DraftError('LOCK_CONFLICT');
  if(draft.asOfDate.getTime()!==set.asOfDate.getTime()||draft.entryDate.getTime()-draft.asOfDate.getTime()!==86400000)throw new DraftError('PAYLOAD_CORRUPT');
  const journal=await tx.journalEntry.findFirst({where:{workspaceId,id:set.journalEntryId},select:{entryDate:true,source:true,status:true,lines:{orderBy:{position:'asc'},select:{position:true,accountId:true,vendorId:true,debit:true,credit:true}}}});
  const lines=journal?.lines.map(l=>({...l,debit:l.debit.toFixed(0),credit:l.credit.toFixed(0)}));
  verifyLockJournal(draft.payload,payloadDigest,draft.entryDate,journal&&lines?{...journal,lines}:null);
  if(!lines||lines.length!==draft.lineCount||lines.reduce((sum,l)=>sum+BigInt(l.debit),BigInt(0))!==BigInt(draft.debitTotal.toFixed(0))||lines.reduce((sum,l)=>sum+BigInt(l.credit),BigInt(0))!==BigInt(draft.creditTotal.toFixed(0)))throw new DraftError('PAYLOAD_CORRUPT');
  const [locked]=await tx.$queryRaw<{lockedAt:Date}[]>`UPDATE "OpeningBalanceSet" SET status='locked',"lockedAt"=CURRENT_TIMESTAMP,"lockedBy"=${userId},"lockReason"=${reason},"lockEvidenceRef"=${evidenceRef},"lockPayloadDigest"=${payloadDigest},"lockRequestDigest"=${requestDigest} WHERE "workspaceId"=${workspaceId} AND id=${openingSetId} AND status='tentative' RETURNING "lockedAt"`;
  if(!locked)throw new DraftError('LOCK_CONFLICT');
  await tx.auditLog.create({data:{workspaceId,actorUserId:userId,action:'OPENING_BALANCE_LOCKED',resourceType:'OpeningBalanceSet',resourceId:openingSetId,before:{status:'tentative'},after:{status:'locked',journalEntryId:set.journalEntryId,payloadDigest,reason,evidenceRef,reconciled:true,noUnresolvedDifferences:true}}});
  return result(locked.lockedAt);
 },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:20000}));}
 catch(e){
  if(isAccountingSerializationFailure(e))throw new DraftError('CONCURRENT_ACCOUNTING_CHANGE');
  if(e instanceof AccountingError)throw new DraftError(e.message,e.status);
  throw e;
 }
}
