import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
export default function AccountingPage() {
  return <div className="space-y-4"><h1 className="text-2xl font-bold">회계</h1><Card><CardContent className="space-y-4 p-6"><p>수동전표를 작성하고 별도 회계 권한으로 확정·역분개합니다. 기존 매출·재무 화면과는 별도입니다.</p><div className="flex gap-6"><Link className="text-primary underline" href="/accounting/ledger">장부 조회</Link><Link className="text-primary underline" href="/accounting/start">회계 시작 준비</Link><Link className="text-primary underline" href="/accounting/accounts">계정과목</Link><Link className="text-primary underline" href="/accounting/journals">수동전표</Link><Link className="text-primary underline" href="/accounting/recon">월별 대사 미리보기</Link></div><p className="text-sm text-muted-foreground">자동분개·월 마감·기초잔액 이관은 이 화면에서 제공하지 않습니다.</p></CardContent></Card></div>;
}
