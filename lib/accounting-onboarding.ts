import { AccountingError, dateOnly, object, parseAccount, parseKrw } from "./accounting-domain";
export const ONBOARDING_SCHEMA_VERSION = 1;
export const semanticTemplates = {
 "asset.cash": {code:"FD_CASH",name:"현금",class:"asset",normalBalance:"debit"},
 "asset.bank": {code:"FD_BANK",name:"보통예금",class:"asset",normalBalance:"debit"},
 "equity.owner_contribution": {code:"FD_OWNER",name:"사업주 투입자본",class:"equity",normalBalance:"credit"},
 "liability.borrowings": {code:"FD_BORROW",name:"차입금",class:"liability",normalBalance:"credit"},
} as const;
export type SemanticKey = keyof typeof semanticTemplates;
export function assertSemanticAccount(key:string,value:{class:string;normalBalance:string;vatType:string;partnerRequired:boolean;active:boolean}) {
 const t=semanticTemplates[key as SemanticKey];
 if(!t||!value.active||value.class!==t.class||value.normalBalance!==t.normalBalance||value.vatType!=="none"||value.partnerRequired)throw new AccountingError("연결된 제품 계정의 의미·활성·VAT·거래처 속성을 변경하거나 호환되지 않는 계정을 연결할 수 없습니다",409);
}
const kinds = ["cash","bank","owner_contribution","borrowing","merchandise","fixed_asset","other_asset","other_liability"] as const;
export type OnboardingLine = {kind:typeof kinds[number];amount:string|null;actualEventDate:string|null;valuationStatus:"known"|"pending";evidenceKind:"receipt"|"bank_record"|"contract"|"advisor"|"other"|null;evidenceReference:string|null};
export type AccountChoice = {key:SemanticKey;accountId:string|null;consent:boolean;code:string;name:string};
export type OnboardingInput = {schemaVersion:1;legalForm:"sole_proprietor"|"corporation"|"unknown";taxRegime:"general"|"simplified"|"exempt"|"mixed"|"unknown";domesticDistribution:"yes"|"no"|"unknown";openingDate:string|null;hasExistingBooks:"yes"|"no"|"unknown";operatedBeforeOpeningDate:"yes"|"no"|"unknown";hadBusinessBeforeBooksStart:"yes"|"no"|"unknown";zeroConfirmed:boolean;lines:OnboardingLine[];accounts:AccountChoice[]};
export function strict(value:unknown,keys:readonly string[]) {const b=object(value);for(const key of Object.keys(b))if(!keys.includes(key))throw new AccountingError(`지원하지 않는 항목: ${key}`);return b;}
function choice<T extends string>(v:unknown,values:readonly T[]):T {if(typeof v!=="string"||!values.includes(v as T))throw new AccountingError("선택값을 확인하세요");return v as T;}
function short(v:unknown,max=80):string {if(typeof v!=="string"||!v.trim()||v.length>max||/[\r\n]|:\/\/|@|\b\d{6,}\b/.test(v))throw new AccountingError("짧은 로컬 참조만 입력하세요. URL·계좌번호·개인정보는 저장하지 마세요");return v.trim();}
function opaqueId(v:unknown):string {if(typeof v!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(v))throw new AccountingError("계정 식별자가 올바르지 않습니다");return v;}
function nullableDate(v:unknown){return v===null?null:dateOnly(v).toISOString().slice(0,10);}
export function parseOnboarding(value:unknown):OnboardingInput {
 const b=strict(value,["schemaVersion","legalForm","taxRegime","domesticDistribution","openingDate","hasExistingBooks","operatedBeforeOpeningDate","hadBusinessBeforeBooksStart","zeroConfirmed","lines","accounts"]);
 if(b.schemaVersion!==1||typeof b.zeroConfirmed!=="boolean"||!Array.isArray(b.lines)||b.lines.length>30||!Array.isArray(b.accounts)||b.accounts.length>4)throw new AccountingError("시작 정보 형식·버전을 확인하세요");
 const tri=["yes","no","unknown"] as const;
 const lines=b.lines.map((v):OnboardingLine=>{const l=strict(v,["kind","amount","actualEventDate","valuationStatus","evidenceKind","evidenceReference"]);if(l.amount!==null&&typeof l.amount!=="string")throw new AccountingError("금액은 원화 정수 문자열 또는 미정이어야 합니다");return {kind:choice(l.kind,kinds),amount:l.amount===null?null:parseKrw(l.amount),actualEventDate:nullableDate(l.actualEventDate),valuationStatus:choice(l.valuationStatus,["known","pending"]),evidenceKind:l.evidenceKind===null?null:choice(l.evidenceKind,["receipt","bank_record","contract","advisor","other"] as const),evidenceReference:l.evidenceReference===null?null:short(l.evidenceReference)};});
 const accounts=b.accounts.map(v=>{const a=strict(v,["key","accountId","consent","code","name"]);if(typeof a.consent!=="boolean")throw new AccountingError("명시적 계정 연결 동의가 필요합니다");const key=choice(a.key,Object.keys(semanticTemplates) as SemanticKey[]),t=semanticTemplates[key];const parsed=parseAccount({code:a.code,name:a.name,class:t.class,normalBalance:t.normalBalance});return{key,accountId:a.accountId===null?null:opaqueId(a.accountId),consent:a.consent,code:parsed.code,name:parsed.name};});
 if(new Set(accounts.map(a=>a.key)).size!==accounts.length||new Set(accounts.map(a=>a.code)).size!==accounts.length)throw new AccountingError("중복 계정 선택입니다");
 return {schemaVersion:1,legalForm:choice(b.legalForm,["sole_proprietor","corporation","unknown"]),taxRegime:choice(b.taxRegime,["general","simplified","exempt","mixed","unknown"]),domesticDistribution:choice(b.domesticDistribution,tri),openingDate:nullableDate(b.openingDate),hasExistingBooks:choice(b.hasExistingBooks,tri),operatedBeforeOpeningDate:choice(b.operatedBeforeOpeningDate,tri),hadBusinessBeforeBooksStart:choice(b.hadBusinessBeforeBooksStart,tri),zeroConfirmed:b.zeroConfirmed,lines,accounts};
}
export function classifyOnboarding(input:OnboardingInput,booksStartDate:string):{status:"collecting"|"review_required"|"migration_required";outcome:"zero_no_journal"|"manual_draft"|null;keys:SemanticKey[];reasons:string[]} {
 dateOnly(booksStartDate);const history=[input.hasExistingBooks,input.operatedBeforeOpeningDate,input.hadBusinessBeforeBooksStart];
 if(history.includes("yes"))return{status:"migration_required",outcome:null,keys:[],reasons:["기존 장부·영업 이력은 이관 검토가 필요합니다"]};
 const reasons:string[]=[];
 if(input.legalForm!=="sole_proprietor"||input.taxRegime!=="general"||input.domesticDistribution!=="yes"||history.some(v=>v!=="no")||!input.openingDate)reasons.push("개인·일반과세·국내 유통·무이력의 명시적 확인이 필요합니다");
 if(!input.lines.length&&!input.zeroConfirmed)reasons.push("빈 입력은 무투입이 아닙니다. 자산·부채·출자 없음 확인이 필요합니다");
 const keys:SemanticKey[]=[];
 const kindKeys:Partial<Record<OnboardingLine["kind"],SemanticKey>>={cash:"asset.cash",bank:"asset.bank",owner_contribution:"equity.owner_contribution",borrowing:"liability.borrowings"};
 if(input.lines.length){
  if(input.zeroConfirmed)reasons.push("무투입 확인과 자금 입력은 함께 적용할 수 없습니다");
  if(input.lines.some(l=>!kindKeys[l.kind]||l.valuationStatus!=="known"||l.amount===null||l.amount==="0"||!l.actualEventDate||!l.evidenceKind||!l.evidenceReference))reasons.push("미정·복잡 자산 또는 증빙·양수 금액 누락은 검토가 필요합니다");
  const dates=new Set(input.lines.map(l=>l.actualEventDate));
  if(dates.size!==1||input.lines.some(l=>l.actualEventDate!==null&&l.actualEventDate<booksStartDate))reasons.push("하나의 실제 발생일이 회계 개시일 이상이어야 합니다");
  const validMoney=input.lines.every(l=>l.amount!==null&&/^(0|[1-9][0-9]{0,17})$/.test(l.amount));
  if(!validMoney)reasons.push("금액은 미정 또는 최대 18자리 원화 정수로 입력하세요");
  const total=validMoney?input.lines.reduce((sum,l)=>sum+BigInt(l.kind==="cash"||l.kind==="bank"?1:-1)*BigInt(l.amount??"0"),BigInt(0)):null;
  if(total!==null&&total!==BigInt(0))reasons.push("실제 자산과 명시적 자금 원천의 차대 합계가 일치해야 합니다");
  for(const l of input.lines){const key=kindKeys[l.kind];if(key&&!keys.includes(key))keys.push(key);}
 }
 return {status:reasons.length?"review_required":"collecting",outcome:reasons.length?null:input.lines.length?"manual_draft":"zero_no_journal",keys:reasons.length?[]:keys,reasons};
}
