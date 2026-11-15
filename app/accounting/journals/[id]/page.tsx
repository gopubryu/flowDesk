import { JournalEditor } from "@/components/accounting/journal-editor";
export default async function JournalPage({ params }: { params: Promise<{ id: string }> }) { return <JournalEditor id={(await params).id}/>; }
