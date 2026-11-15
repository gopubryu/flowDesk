"use client";
import { useRef, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
type Option = { id: string; code: string; name: string };
export function CodeNameField({ label, rows, value, disabled, onSelect }: { label: string; rows: Option[]; value: string; disabled: boolean; onSelect: (id: string) => void }) {
  const [open,setOpen]=useState(false), [query,setQuery]=useState("");
  const field=useRef<HTMLInputElement>(null);
  const selected=rows.find(r=>r.id===value);
  function openSearch() { if (disabled) return; setQuery(""); setOpen(true); }
  function close() { setOpen(false); requestAnimationFrame(()=>field.current?.focus()); }
  return <div className="min-w-48"><div className="flex gap-1"><Input ref={field} aria-label={label} value={selected ? `${selected.code} · ${selected.name}` : ""} placeholder={label} readOnly disabled={disabled} onDoubleClick={openSearch} onKeyDown={e=>{if(e.key === "Enter"){e.preventDefault();openSearch();}}}/><Button type="button" variant="outline" size="icon" aria-label={`${label} 검색`} disabled={disabled} onClick={openSearch}><Search className="h-4 w-4"/></Button></div>
    <Dialog open={open&&!disabled} onOpenChange={next=>{if(!next)close();}}><DialogContent onClose={close}><DialogHeader><DialogTitle>{label} 검색</DialogTitle></DialogHeader><Input aria-label={`${label} 검색어`} placeholder="코드 · 이름 검색" autoFocus value={query} onChange={e=>setQuery(e.target.value)}/><div className="my-3 max-h-64 overflow-auto">{rows.filter(r=>`${r.code} ${r.name}`.toLowerCase().includes(query.toLowerCase())).map(row=><Button key={row.id} type="button" variant="ghost" className="w-full justify-start" onClick={()=>{if(disabled)return;onSelect(row.id);close();}}>{row.code} · {row.name}</Button>)}{!rows.some(r=>`${r.code} ${r.name}`.toLowerCase().includes(query.toLowerCase()))&&<p>검색 결과가 없습니다.</p>}</div><Button type="button" variant="outline" onClick={()=>{if(disabled)return;onSelect("");close();}}>선택 해제</Button></DialogContent></Dialog>
  </div>;
}
