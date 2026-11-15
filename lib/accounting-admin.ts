import {AccountingError,dateOnly,object,text} from "./accounting-domain";
import {parsePeriodYear} from "./accounting-period";
export function accountingReason(value:unknown){try{return text(value,"reason");}catch{throw new AccountingError("Accounting change reason is required (maximum 2000 characters)");}}
export function parseAccountingGrant(value:unknown,actorUserId:string){
 const body=object(value);
 for(const key of Object.keys(body))if(!["workspaceId","targetUserId","canPost","canClose","reason","confirmSelf"].includes(key))throw new AccountingError("Unsupported accounting grant field");
 const targetUserId=text(body.targetUserId,"targetUserId");
 if(typeof body.canPost!=="boolean"||typeof body.canClose!=="boolean"||(body.confirmSelf!==undefined&&typeof body.confirmSelf!=="boolean"))throw new AccountingError("Explicit accounting grant flags are required");
 if(targetUserId===actorUserId&&body.confirmSelf!==true)throw new AccountingError("Explicit self grant confirmation is required");
 return {targetUserId,canPost:body.canPost,canClose:body.canClose,reason:accountingReason(body.reason),confirmSelf:body.confirmSelf===true};
}
export function parseAccountingSettings(value:unknown){
 const body=object(value);
 for(const key of Object.keys(body))if(!["workspaceId","fiscalYearStartMonth","fiscalYearStartDay","booksStartDate","confirmSettings","reason"].includes(key))throw new AccountingError("Unsupported accounting setting field");
 if(body.confirmSettings!==true)throw new AccountingError("Explicit accounting settings confirmation is required");
 const month=body.fiscalYearStartMonth,day=body.fiscalYearStartDay;
 if(typeof month!=="number"||typeof day!=="number"||!Number.isInteger(month)||!Number.isInteger(day)||month<1||month>12||day<1||day>31)throw new AccountingError("Invalid fiscal year settings");
 // An annual fiscal start must also exist in a non-leap year.
 dateOnly(`2001-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`);
 const booksStartDate=dateOnly(body.booksStartDate);parsePeriodYear(booksStartDate.toISOString().slice(0,4));
 return {fiscalYearStartMonth:month,fiscalYearStartDay:day,booksStartDate,reason:accountingReason(body.reason)};
}
