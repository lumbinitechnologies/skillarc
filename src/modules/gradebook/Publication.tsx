"use client"

import { useState } from "react"
import { supabase } from "@/lib/supabase"
import { getPrivateStorageHref } from "@/lib/private-storage"
import type { Assessment, ResultChange } from "./results"

type Save = (entries:ResultChange[])=>Promise<boolean>
type Version = {revision:number; submitted_at:string; code_content:string|null; file_url:string|null}
const action = "rounded-lg border border-slate-300 bg-white p-2 text-xs font-bold text-slate-800 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-indigo-500"

export function WorkHistory({submissionId}:{submissionId:string}) {
  const [list,setList] = useState<Version[]|null>(null)
  const [error,setError] = useState(false)
  async function read() {
    setError(false)
    const {data,error} = await supabase.rpc("submission_versions",{p_submission:submissionId})
    if (error || !data?.length) setError(true)
    else setList(data)
  }
  return (
    <details className="rounded-xl border p-3 text-sm" onToggle={event=>{
      if (event.currentTarget.open) void read()
      else setList(null)
    }}>
      <summary className="cursor-pointer font-bold">Submission history</summary>
      {error ? <button type="button" className={action} onClick={read}>Could not read history. Retry</button>
        : !list ? <p role="status">Loading versions…</p>
        : list.map(item=>{
          const url=getPrivateStorageHref(item.file_url,"assignments")
          return <div key={item.revision} className="mt-2 border-t pt-2">
            <strong>Version {item.revision}</strong> · {new Date(item.submitted_at+"Z").toLocaleString()}
            {item.code_content && <p className="whitespace-pre-wrap break-words">{item.code_content}</p>}
            {url && <a href={url} className="underline">Download version {item.revision}</a>}
          </div>
        })}
    </details>
  )
}

export function Publication({state,save,busy,label="result",dirty=false}:{
  state:Assessment; save:Save; busy:boolean; label?:string; dirty?:boolean
}) {
  const {events,draft,canPublish,published,change}=state
  if (!events.length) return null
  return (
    <div className="space-y-2 text-xs text-slate-700">
      {published && <p className="font-semibold text-emerald-800">Published · {published.score}/{published.maximum}</p>}
      {draft?.action==="draft" && <p>Private draft · {draft.score}/{draft.maximum}</p>}
      {!published && draft?.action==="unpublish" && <p>Not published</p>}
      <div className="flex flex-wrap gap-1">
        {canPublish && <button className={action} type="button" disabled={busy || dirty}
          onClick={()=>save([change("publish")])}>Publish {label}</button>}
        {published && <button className={action} type="button" disabled={busy || dirty}
          onClick={()=>save([change("unpublish")])}>Unpublish {label}</button>}
      </div>
      <details>
        <summary className="cursor-pointer">Publication history</summary>
        <ol className="mt-1 space-y-1 text-left">
          {events.slice().reverse().map(event=><li key={event.sequence} className="border-l-2 pl-2">
            <p>{event.action==="publish" ? "Published" : event.action==="unpublish" ? "Unpublished" : "Draft"} · {event.score}/{event.maximum}</p>
            <p>{event.automatic ? "Automatic marking" : "Faculty"} · {new Date(event.recorded_at).toLocaleString()}</p>
            {event.feedback && <p className="whitespace-pre-wrap">{event.feedback}</p>}
          </li>)}
        </ol>
      </details>
    </div>
  )
}

export function GradeCell({label,state,save,maximum,busy,current}:{
  label:string; state:Assessment; save:Save;maximum:number;busy:boolean;current?:string
}) {
  const initial=state.draft ? String(state.draft.score) : current ?? ""
  const [value,setValue] = useState(initial)
  const [error,setError] = useState("")
  const handleSave=async()=>{
    const score=Number(value)
    if (!value.trim() || !Number.isFinite(score) || score<0 || score>maximum) {
      setError("Enter a score between 0 and "+maximum+".")
      return
    }
    setError("")
    await save([{...state.change("draft"),score}])
  }
  return <div className="min-w-36 space-y-2">
    <input type="number" min={0} max={maximum} step="any" aria-label={label+" score"}
      value={value} onChange={e=>{setValue(e.target.value);setError("")}}
      className="w-full rounded-lg border p-2" disabled={busy}/>
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    <button type="button" className={action} disabled={busy || value===initial} onClick={handleSave}>
      Save {label} draft
    </button>
    <Publication state={state} save={save} busy={busy} label={label} dirty={value!==initial} />
  </div>
}
