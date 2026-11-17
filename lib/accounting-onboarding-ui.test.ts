import assert from "node:assert/strict";
import test from "node:test";
import {onboardingMessage} from "./accounting-onboarding-ui";
test("onboarding UI preserves Korean actionable403409 and never displays arbitrary server English",()=>{
 assert.equal(onboardingMessage(Object.assign(new Error("변경은 ADMIN 관리 권한이 필요합니다"),{status:403})),"[403] 변경은 ADMIN 관리 권한이 필요합니다");
 assert.equal(onboardingMessage(Object.assign(new Error("회계 설정이 변경되었습니다. 다시 저장하세요"),{status:409})),"[409] 회계 설정이 변경되었습니다. 다시 저장하세요");
 assert.ok(!onboardingMessage(new Error("internal SQL detail secret")).includes("SQL"));
});
