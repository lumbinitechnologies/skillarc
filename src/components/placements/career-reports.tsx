"use client"

import { PracticeGuidance } from "./practice-guidance"
import { useState } from "react"
import { BriefcaseBusiness, Building2, Users } from "lucide-react"
import { Card, Input, Select, StatCard } from "@/components/placements-ui"
import type { PlacementDashboardData } from "@/lib/dashboard-read-model-types"

export function Roster({ data }: { data: PlacementDashboardData }) {
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState("")
  const [filter, setFilter] = useState("")
  const sites = new Map(data.campuses.map(c => [c.id, c.name]))
  const students = data.students.filter(item =>
    (!scope || scope === item.institution_id) &&
    (!filter || (filter === "selected" ? !!item.company : !item.company)) &&
    [item.name, item.program, item.year, item.company].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
  return <Card className="space-y-5">
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <label>Search students
        <Input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Name, program, year or recruiter" />
      </label>
      {data.campuses.length > 1 && <label>Campus
        <Select value={scope} onChange={e => setScope(e.target.value)}>
          <option value="">All campuses</option>
          {data.campuses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </label>}
      <label>Selection
        <Select value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">All students</option>
          <option value="selected">Selected</option>
          <option value="none">No recorded selection</option>
        </Select>
      </label>
    </div>
    <p role="status">{students.length} of {data.students.length} active students in your scope</p>
    {students.length ? <div className="overflow-x-auto">
      <table className="w-full text-left [&_td]:p-3 [&_th]:p-3">
        <caption className="sr-only">Placement selections for enrolled students</caption>
        <thead className="bg-slate-50"><tr><th>Student</th><th>Program</th><th>Admission year</th><th>Selection</th></tr></thead>
        <tbody className="divide-y">{students.map(item =>
          <tr key={item.id}>
            <th scope="row">{item.name ?? "Name unavailable"}<span className="block text-xs font-normal">{sites.get(item.institution_id)}</span></th>
            <td>{item.program ?? "Unassigned"}</td>
            <td>{item.year ?? "Unknown"}</td>
            <td>{item.company ? "Selected · " + item.company : "No recorded selection"}</td>
          </tr>)}</tbody>
      </table>
    </div> : <p>{data.students.length ? "No results. Try another name or remove a filter." : "No students to show."}</p>}
  </Card>
}

export function Reports({ data }: { data: PlacementDashboardData }) {
  const [group, setGroup] = useState<"program" | "year" | "company">("program")
  const selected = data.students.filter(item => item.company)
  const counts = new Map<string, { count: number; selected: number }>()
  for (const item of data.students) {
    const key = String(item[group] ?? (group === "company" ? "No recorded selection" : "Unknown"))
    const entry = counts.get(key) ?? { count: 0, selected: 0 }
    if (item.company) entry.selected++
    entry.count++
    counts.set(key, entry)
  }
  return <section className="grid gap-5">
    <div className="grid gap-4 sm:grid-cols-3">
      <StatCard label="Accepting applications" value={data.drives.filter(d => d.open).length} icon={<BriefcaseBusiness />} />
      <StatCard label="Active companies" value={data.companies.filter(c => !c.archived).length} icon={<Building2 />} />
      <StatCard label="Students selected" value={selected.length + " / " + data.students.length} icon={<Users />} />
    </div>
    <PracticeGuidance summary={{ open: data.drives.filter(d => d.open).length, companies: data.companies.filter(c => !c.archived).length,
      selected: selected.length, active: data.students.length }} />
    <Card className="space-y-4">
      <h2 className="text-lg font-bold">Recorded selections</h2>
      <p>Each active student in your scope counts once, using their latest recorded selection. Students without a recorded selection may still have applications in progress.</p>
      <label className="block max-w-sm">Group by
        <Select value={group} onChange={e => setGroup(e.target.value as typeof group)}>
          <option value="program">Program</option>
          <option value="year">Admission year</option>
          <option value="company">Recruiter</option>
        </Select>
      </label>
      {!counts.size && <p>No student records in your scope.</p>}
      {Array.from(counts).sort(([a], [b]) => a.localeCompare(b)).map(([label, item]) =>
        <div key={label} className="grid gap-2">
          <div className="flex justify-between gap-3">
            <span className="break-words">{label}</span>
            <strong>{group === "company" ? item.count : item.selected + " of " + item.count + " selected"}</strong>
          </div>
          <progress aria-label={label} className="h-2 w-full accent-[#A34C16]"
            max={group === "company" ? data.students.length : item.count} value={group === "company" ? item.count : item.selected} />
        </div>)}
    </Card>
  </section>
}
