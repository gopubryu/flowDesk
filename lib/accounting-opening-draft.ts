import {createHash} from "node:crypto";
import type {OpeningFile,OpeningSnapshot} from "./accounting-opening-csv";
import {openingFiles} from "./accounting-opening-csv";
export type DraftLine={accountId:string;vendorId:string|null;debit:string;credit:string};
type DigestJson=null|boolean|number|string|readonly DigestJson[]|{readonly [key:string]:DigestJson};
function canonicalJson(value:DigestJson):string{
 if(value===null||typeof value!=="object")return JSON.stringify(value);
 if(Array.isArray(value))return `[${value.map(canonicalJson).join(",")}]`;
 const record=value as {readonly [key:string]:DigestJson};
 return `{${Object.keys(record).sort().map(key=>`${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}
export const digest=(x:DigestJson)=>createHash("sha256").update(canonicalJson(x)).digest("hex");
export function sourceHash(files:Record<OpeningFile,Uint8Array>){return digest(openingFiles.map(key=>[key,createHash("sha256").update(files[key]).digest("hex")]));}
export function draftConfirmation(workspaceId:string,asOfDate:string,source:string,snapshot:string,payload:string){return digest(["opening-csv-draft-v1",workspaceId,asOfDate,source,snapshot,payload]);}
export function draftMetadata(previewDigest:FormDataEntryValue|null,revision:FormDataEntryValue|null){
 if(typeof previewDigest!=="string"||previewDigest.length!==64||!/^[a-f0-9]{64}$/.test(previewDigest)||typeof revision!=="string"||!/^(0|[1-9]\d{0,9})$/.test(revision)||String(Number(revision))!==revision||Number(revision)>=2147483647)throw new Error("Invalid confirmation or revision");
 return {previewDigest,expectedRevision:Number(revision)};
}
export function candidateTotals(lines:DraftLine[]){let d=BigInt(0),c=BigInt(0);for(const x of lines){d+=BigInt(x.debit);c+=BigInt(x.credit);}return {debit:String(d),credit:String(c)};}
export function snapshotHash(s:OpeningSnapshot){
 const order=<T extends {id:string}>(rows:T[])=>[...rows].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 return digest([s.booksStartDate,s.closed,order(s.accounts).map(a=>[a.id,a.code,a.active,a.vatType,a.partnerRequired]),order(s.vendors).map(v=>[v.id,v.code])]);
}
export type DraftView={completeness:"not_validated"|"valid_draft";revision:number;stale:boolean;staleReasons:string[];asOfDate:string|null;entryDate:string|null;payloadDigest:string|null;snapshotDigest:string|null;canPost:boolean;openingJournalId:string|null;openingSetId?:string|null;openingStatus?:'tentative'|'locked'|null;canClose?:boolean;preview:{candidateTotals:ReturnType<typeof candidateTotals>;openingLines:(DraftLine & {accountCode:string|null;accountName:string|null;vendorCode:string|null;vendorName:string|null})[]}|null};
