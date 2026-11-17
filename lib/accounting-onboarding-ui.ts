import {accountingAdminMessage} from "./accounting-admin-ui";
export function onboardingMessage(error:unknown){
 if(error instanceof Error&&/[가-힣]/.test(error.message)&&error.message.length<=1000){const status="status" in error&&typeof error.status==="number"?`[${error.status}] `:"";return status+error.message;}
 return accountingAdminMessage(error);
}
