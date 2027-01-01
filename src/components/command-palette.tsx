"use client"

import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { useRouter } from "next/navigation"
import { Search, ArrowRight, BookOpen, Command, GraduationCap, Hash, Layers, Settings, User, Users, Bell, ClipboardCheck } from "lucide-react"
import { useDashboardSession } from "@/components/dashboard-session-provider"
import { dashboardNavigation } from "@/lib/dashboard-navigation"
import { ROLES } from "@/constants/roles"

type Result = { id: string; type: string; title: string; subtitle: string; href: string }
type Role = typeof ROLES[keyof typeof ROLES]
type SearchState = { query: string; status: "loading" | "ready" | "error"; results: Result[] }

function validResult(value: unknown): value is Result {
  if (!value || typeof value !== "object") return false
  const item = value as Record<string, unknown>
  return ["id", "type", "title", "subtitle", "href"].every(key => typeof item[key] === "string") &&
    typeof item.href === "string" && /^\/dashboard\/(?!\/)[^?#\\]*$/.test(item.href)
}

// Keep aliases attached to destinations, so shared names across roles do not
// accidentally inherit the wrong meanings. Only displayed navigation is searched.
const pathKeywords: Record<string, string> = {
  "/dashboard/institution-admin/admissions": "apply applications",
  "/dashboard/institution-admin/intakes": "batch cohort",
  "/dashboard/institution-admin/billing": "fees payment",
  "/dashboard/institution-admin/warnings": "alerts issues",
  "/dashboard/institution-admin/departments": "dept",
  "/dashboard/institution-admin/programs": "degree course",
  "/dashboard/institution-admin/sections": "class division",
  "/dashboard/institution-admin/faculty": "teacher professor",
  "/dashboard/institution-admin/faculty-subjects": "allocate map",
  "/dashboard/institution-admin/students": "learner pupil",
  "/dashboard/institution-admin/parents": "guardian",
  "/dashboard/institution-admin/subjects": "subject",
  "/dashboard/institution-admin/timetable": "schedule",
  "/dashboard/institution-admin/attendance": "present absent",
  "/dashboard/institution-admin/events": "calendar activity",
  "/dashboard/institution-admin/placements": "job career",
  "/dashboard/faculty/subjects": "subject teach assignment quiz homework grade marks syllabus module",
  "/dashboard/faculty/attendance": "present absent roll",
  "/dashboard/faculty/timetable": "schedule period class",
  "/dashboard/faculty/events": "calendar activity exam",
  "/dashboard/faculty/placements": "job career interview",
  "/dashboard/faculty/profile": "account settings",
  "/dashboard/student/attendance": "present absent roll",
  "/dashboard/student/subjects": "subject assignment quiz homework syllabus module",
  "/dashboard/student/todo": "task pending deadline",
  "/dashboard/student/timetable": "schedule period class",
  "/dashboard/student/report-card": "marks result score report grades",
  "/dashboard/student/admissions": "apply application enroll",
  "/dashboard/student/billing": "payment fee invoice receipt",
  "/dashboard/student/events": "calendar activity exam",
  "/dashboard/student/placements": "job career interview",
  "/dashboard/parent/attendance": "present absent",
  "/dashboard/parent/timetable": "schedule class",
  "/dashboard/parent/assignments": "homework task quiz",
  "/dashboard/parent/grades": "marks result score",
  "/dashboard/parent/billing": "payment fee",
  "/dashboard/parent/events": "calendar exam",
  "/dashboard/account/profile": "account profile settings",
}
const typeIcons: Record<string, React.ElementType> = {
  Student: Users, Faculty: GraduationCap, Course: BookOpen, Department: Layers, Program: Hash,
}
const subscribePlatform = () => () => {}
function readPlatform() {
  return /(Mac|iPhone|iPod|iPad)/i.test(`${navigator.platform || ""} ${navigator.userAgent || ""}`)
}

export default function CommandPalette({ role }: { role: string }) {
  const router = useRouter()
  const isMac = useSyncExternalStore(subscribePlatform, readPlatform, () => true)
  const session = useDashboardSession()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<SearchState>({ query: "", status: "ready", results: [] })
  const inputRef = useRef<HTMLInputElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const close = useCallback((restore = true) => {
    setOpen(false)
    if (restore) requestAnimationFrame(() => (returnFocus.current?.isConnected ? returnFocus.current : triggerRef.current)?.focus())
  }, [])
  const show = useCallback(() => {
    returnFocus.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement : triggerRef.current
    setQuery("")
    setActive(0)
    setState({ query: "", status: "ready", results: [] })
    setOpen(true)
  }, [])
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        if (open) close(); else show()
      } else if (event.key === "Escape" && open) {
        event.preventDefault(); close()
      }
    }
    document.addEventListener("keydown", keydown)
    return () => document.removeEventListener("keydown", keydown)
  }, [open, show, close])
  useEffect(() => { if (open) inputRef.current?.focus() }, [open])
  useEffect(() => {
    if (!open || query.trim().length < 2) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: controller.signal, cache: "no-store" })
        if (!response.ok) throw new Error("Search unavailable")
        const payload: unknown = await response.json()
        if (!payload || typeof payload !== "object" || !("results" in payload) || !Array.isArray(payload.results) || !payload.results.every(validResult)) throw new Error("Invalid search response")
        if (!controller.signal.aborted) setState({ query, status: "ready", results: payload.results })
      } catch {
        if (!controller.signal.aborted) setState({ query, status: "error", results: [] })
      }
    }, 300)
    return () => { clearTimeout(timer); controller.abort() }
  }, [open, query, attempt])

  const items = dashboardNavigation(session?.org_type ?? "college", session ? {
    role: role as Role, features: session.features, is_timetable_builder: session.is_timetable_builder,
  } : null)
  const personalPages = role === ROLES.FACULTY ? [{ name: "Attendance", path: "/dashboard/faculty/attendance", icon: ClipboardCheck }] : []
  const pages = [...items, ...personalPages, { name: "Account profile", path: "/dashboard/account/profile", icon: User },
    { name: "Account settings", path: "/dashboard/account/settings", icon: Settings },
    { name: "Notifications", path: "/dashboard/account/notifications", icon: Bell }]
    .filter((item, index, all) => all.findIndex(other => other.path === item.path) === index)
    .filter(item => `${item.name} ${item.name === "Overview" ? "home dashboard" : ""} ${pathKeywords[item.path] ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()))
  const pending = open && query.trim().length >= 2 && (state.query !== query || state.status === "loading")
  const error = state.query === query && state.status === "error"
  const results = state.query === query && state.status === "ready" ? state.results : []
  const options = [...pages.map(page => ({ key: page.path, title: page.name, subtitle: "Page", href: page.path, icon: page.icon })),
    ...results.map(item => ({ key: `${item.type}-${item.id}`, title: item.title, subtitle: [item.type, item.subtitle].filter(Boolean).join(" · "), href: item.href, icon: typeIcons[item.type] ?? Hash }))]
  const selected = Math.min(active, Math.max(options.length - 1, 0))
  useEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>(`#search-option-${selected}`)?.scrollIntoView({ block: "nearest" })
  }, [open, selected, query, results.length, pages.length])
  const navigate = (href: string) => { close(false); router.push(href) }
  const trapFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return
    const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button:not([disabled])"))
    if (!focusable.length) return
    const index = focusable.indexOf(document.activeElement as HTMLElement)
    if (event.shiftKey && index <= 0) { event.preventDefault(); focusable[focusable.length - 1].focus() }
    else if (!event.shiftKey && index === focusable.length - 1) { event.preventDefault(); focusable[0].focus() }
  }
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (options.length) setActive(index => (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length)
    } else if (event.key === "Enter" && options[selected]) {
      event.preventDefault(); navigate(options[selected].href)
    }
  }
  return <>
    <button ref={triggerRef} type="button" onClick={show} aria-label="Search" title={isMac ? "Search (⌘K)" : "Search (Ctrl+K)"} className="flex h-11 w-11 min-w-0 items-center justify-center gap-3 rounded-full border border-gray-200 bg-gray-50 py-2.5 text-sm text-gray-500 hover:bg-white sm:h-auto sm:w-auto sm:flex-1 sm:justify-start sm:px-4">
      <Search size={16}/><span className="hidden flex-1 text-left sm:inline">Search anything…</span><kbd className="hidden items-center gap-1 rounded-md border border-gray-200 bg-white px-1.5 py-0.5 text-[10px] lg:inline-flex">{isMac ? <><Command size={10}/> K</> : "Ctrl K"}</kbd>
    </button>
    {open && <div className="fixed inset-0 z-[60] flex justify-center bg-slate-950/40 px-4 pt-[15vh] backdrop-blur-sm" onMouseDown={event => { if (event.target === event.currentTarget) close() }}>
      <div role="dialog" aria-modal="true" aria-label="Search SkillArc" onKeyDown={trapFocus} className="h-fit max-h-[75vh] w-full max-w-[560px] overflow-hidden rounded-[24px] border border-slate-200/80 bg-white shadow-[0_25px_65px_rgba(0,0,0,0.2)]">
        <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4"><Search size={18}/>
          <input ref={inputRef} role="combobox" aria-label="Search pages and records" aria-expanded="true" aria-controls="search-options" aria-autocomplete="list" aria-busy={pending} aria-activedescendant={options.length ? `search-option-${selected}` : undefined}
            value={query} onChange={event => { const next = event.target.value; setQuery(next); setActive(0); setState({ query: next, status: next.trim().length >= 2 ? "loading" : "ready", results: [] }) }} onKeyDown={onKeyDown} placeholder="Search pages and records…" className="min-w-0 flex-1 bg-transparent text-sm outline-none" autoComplete="off"/>
          <button type="button" onClick={() => close()} aria-label="Close search" className="text-xs text-slate-500">ESC</button>
        </div>
        <div ref={listRef} className="max-h-[min(420px,50vh)] overflow-y-auto overscroll-contain py-2" role="listbox" id="search-options" aria-label="Search results">
          {options.map((item, index) => {
            const Icon = item.icon
            return <Fragment key={item.key}>
              {(index === 0 || index === pages.length) && <div role="presentation" className={`px-5 py-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400 ${index === pages.length && pages.length ? "mt-1 border-t border-slate-100 pt-3" : ""}`}>{index < pages.length ? (query ? "Pages" : "Quick Navigation") : "Results"}</div>}
              <button id={`search-option-${index}`} type="button" role="option" aria-selected={selected === index} onMouseEnter={() => setActive(index)} onClick={() => navigate(item.href)} className={`flex w-full items-center gap-3 px-5 py-2.5 text-left transition-colors ${selected === index ? "bg-[#E57D37]/8 text-slate-900" : "text-slate-600 hover:bg-slate-50"}`}>
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${selected === index ? "bg-[#E57D37]/15 text-[#E57D37]" : "bg-slate-100 text-slate-500"}`}><Icon size={14}/></span>
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{item.title}</span>{item.subtitle !== "Page" && <span className="block truncate text-[11px] text-slate-400">{item.subtitle}</span>}</span>
              {selected === index && <ArrowRight size={12} className="shrink-0 text-[#E57D37]"/>}
              </button>
            </Fragment>
          })}
        </div>
        <div role="status" aria-live="polite" className="px-5 py-3 text-sm text-slate-500">
          {pending ? "Searching records…" : error ? "Records could not be loaded." : query.trim().length >= 2 && options.length === 0 ? "No results found" : ""}
        </div>
        {error && <button type="button" onClick={() => { setState({ query, status: "loading", results: [] }); setAttempt(n => n + 1); inputRef.current?.focus() }} className="mx-5 mb-4 text-sm font-semibold text-orange-700">Try again</button>}
        <div className="flex gap-4 border-t border-slate-100 bg-slate-50/50 px-5 py-2.5 text-[10px] font-semibold text-slate-400" aria-hidden="true"><span>↑↓ Navigate</span><span>↵ Open</span><span>esc Close</span></div>
      </div>
    </div>}
  </>
}
