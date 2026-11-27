import {AccountingError, object, parseJournal} from './accounting-domain';
import {digest, type DraftLine} from './accounting-opening-draft';

export function parseOpeningPost(value:unknown){
 const {workspaceId,expectedRevision,payloadDigest,snapshotDigest}=object(value);
 if(Object.keys(object(value)).length!==4||typeof workspaceId!=='string'||workspaceId.trim()!==workspaceId||!workspaceId||workspaceId.length>200||typeof expectedRevision!=='number'||!Number.isInteger(expectedRevision)||expectedRevision<1||expectedRevision>=2147483647||typeof payloadDigest!=='string'||!/^[a-f0-9]{64}$/.test(payloadDigest)||typeof snapshotDigest!=='string'||!/^[a-f0-9]{64}$/.test(snapshotDigest))throw new AccountingError('Invalid opening confirmation');
 return {workspaceId,expectedRevision,payloadDigest,snapshotDigest};
}

export function assertOpeningMappings(lines:DraftLine[],accounts:{id:string;active:boolean;partnerRequired:boolean}[],vendors:{id:string}[]){
 const byId=new Map(accounts.map(a=>[a.id,a])),vendorIds=new Set(vendors.map(v=>v.id)),net=new Map<string,bigint>();
 const changed=()=>new AccountingError("SNAPSHOT_CHANGED",409);
 for(const l of lines){
  const a=byId.get(l.accountId);
  if(!a?.active||a.partnerRequired!==(l.vendorId!==null)||(l.vendorId!==null&&!vendorIds.has(l.vendorId)))throw changed();
  if(a.partnerRequired)net.set(a.id,(net.get(a.id)??BigInt(0))+BigInt(l.debit)-BigInt(l.credit));
 }
 if([...net.values()].some(n=>n===BigInt(0)))throw changed();
}

export function verifyOpeningPayload(value:unknown,hash:string):DraftLine[]{
 try{
  const {lines}=parseJournal({entryDate:'2000-01-01',lines:value});
  const pairs=new Set<string>();
  for(const [i,line] of lines.entries()){
   const raw=object((value as unknown[])[i]);
   if(Object.keys(raw).length!==4||Object.entries(line).some(([k,v])=>raw[k]!==v))throw new Error();
   const key=JSON.stringify([line.accountId,line.vendorId]);
   if(pairs.has(key))throw new Error();pairs.add(key);
  }
  if(digest(lines)!==hash)throw new Error();
  return lines;
 }catch{throw new AccountingError('PAYLOAD_CORRUPT',409);}
}
