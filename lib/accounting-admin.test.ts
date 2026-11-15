import assert from "node:assert/strict";
import test from "node:test";
import {parseAccountingSettings,parseAccountingGrant} from "./accounting-admin";
test("grants require explicit flags and self confirmation, never accept actor/role spoofing",()=>{
 const good={targetUserId:"target",canPost:true,canClose:false,reason:"담당자 지정"};
 assert.deepEqual(parseAccountingGrant(good,"admin"),{...good,confirmSelf:false});
 assert.throws(()=>parseAccountingGrant({...good,targetUserId:"admin"},"admin"),{status:400});
 assert.equal(parseAccountingGrant({...good,targetUserId:"admin",confirmSelf:true},"admin").confirmSelf,true);
 for(const extra of [{canPost:"true"},{canClose:undefined},{reason:""},{userId:"forged"},{role:"ADMIN"},{confirmSelf:"true"}])assert.throws(()=>parseAccountingGrant({...good,...extra},"admin"),{status:400});
});
test("settings require explicit confirmation, full valid annual fiscal date, supported books date and reason",()=>{
 const good={fiscalYearStartMonth:1,fiscalYearStartDay:1,booksStartDate:"2027-01-01",confirmSettings:true,reason:"회계 기준 확인"};
 assert.equal(parseAccountingSettings(good).booksStartDate.toISOString().slice(0,10),"2027-01-01");
 for(const extra of [{confirmSettings:false},{reason:" "},{fiscalYearStartMonth:2,fiscalYearStartDay:29},{fiscalYearStartMonth:4,fiscalYearStartDay:31},{fiscalYearStartMonth:1.2},{booksStartDate:"2027-02-30"},{booksStartDate:"9999-01-01"},{role:"ADMIN"}])assert.throws(()=>parseAccountingSettings({...good,...extra}),{status:400});
});
