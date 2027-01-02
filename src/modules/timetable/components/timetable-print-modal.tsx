"use client"

import { useRef, useEffect } from "react"
import { useCurrentTime } from "@/hooks/use-current-time"
import { timetableCsv, timetableCalendar } from "../timetable-export"
import { Printer, FileSpreadsheet, Calendar as CalendarIcon, X } from "lucide-react"
import type { Slot } from "../types/timetable.types"

interface Props {
  open: boolean
  onClose: () => void
  timeZone: string | null
  institutionName?: string
  programName?: string
  sectionName?: string
  semester?: number | string
  week?: {
    id: string
    title?: string | null
    week_number?: number
    start_date: string
    end_date: string
  } | null
  slots: Slot[]
  periods: Array<{ id: string; label: string; time: string }>
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

export default function TimetablePrintModal({
  open,
  onClose,
  timeZone,
  institutionName = "SkillArc",
  programName,
  sectionName = "Timetable",
  semester,
  week,
  slots,
  periods,
}: Props) {
  const printRef = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const now = useCurrentTime()
  useEffect(() => {
    const modal = dialog.current
    if (!modal || !open) return
    const trigger = document.activeElement
    modal.showModal()
    return () => {
      modal.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [open])

  if (!open) return null

  const ics = now ? timetableCalendar(slots, periods, timeZone, new Date(now), week) : null
  function download(text: string, format: "csv" | "ics") {
    const mime = format === "csv" ? "text/csv" : "text/calendar"
    const url = URL.createObjectURL(new Blob([text], { type: mime + ";charset=utf-8" }))
    const link = document.createElement("a")
    link.href = url
    link.download = "Timetable_" + sectionName.replace(/[^\p{L}\p{N}-]+/gu, "_") +
      (week ? "_" + week.start_date : "") + "." + format
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <dialog ref={dialog} aria-label="Timetable export" onCancel={onClose}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-5xl rounded-3xl bg-white p-0 backdrop:bg-slate-950/45">
      <div className="relative flex max-h-[92vh] w-full max-w-5xl flex-col rounded-3xl bg-white shadow-2xl border border-slate-100 overflow-hidden font-sans">
        {/* Modal Top Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4 print:hidden bg-slate-50">
          <div>
            <h2 className="text-base font-bold text-slate-900 font-['Plus_Jakarta_Sans']">
              Timetable Export & Print Center
            </h2>
            <p className="text-xs text-slate-500">
              Print the displayed schedule or download a spreadsheet or calendar file.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => download(timetableCsv(slots, periods), "csv")}
              className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition shadow-xs"
            >
              <FileSpreadsheet size={15} className="text-emerald-600" /> Export CSV
            </button>
            <button
              disabled={!ics}
              onClick={() => ics && download(ics, "ics")}
              className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition shadow-xs"
            >
              <CalendarIcon size={15} className="text-[#E57D37]" /> Export .ICS
            </button>
            <button
              onClick={() => window.print()}
              className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E57D37] to-[#EAAD62] px-4 py-2 text-xs font-bold text-white hover:opacity-95 transition shadow-sm"
            >
              <Printer size={15} /> Print Timetable
            </button>
            <button
              aria-label="Close timetable export"
              onClick={onClose}
              className="ml-2 flex h-8 w-8 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 transition"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {!ics && <p role="status" className="px-6 py-2 text-sm text-amber-900 print:hidden">
          Calendar export needs classes with valid period times and a configured campus time zone.
        </p>}

        {/* Printable View Area */}
        <div className="flex-1 overflow-y-auto p-6 bg-slate-100/60">
          <div
            ref={printRef}
            className="mx-auto max-w-4xl bg-white p-8 rounded-2xl shadow-sm border border-slate-200 print:m-0 print:p-0 print:border-none print:shadow-none"
          >
            {/* College Header */}
            <div className="flex items-start justify-between border-b-2 border-slate-900 pb-5 mb-6">
              <div>
                <div className="flex items-center gap-2">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-tr from-[#E57D37] to-[#EAAD62] text-white font-extrabold text-sm shadow-sm">
                    S
                  </div>
                  <div>
                    <h1 className="text-lg font-black text-slate-900 tracking-tight font-['Plus_Jakarta_Sans']">
                      {institutionName}
                    </h1>
                    <p className="text-[10px] text-slate-500 font-semibold tracking-wider uppercase">
                      Academic timetable
                    </p>
                  </div>
                </div>
              </div>

              <div className="text-right text-xs space-y-0.5">
                <p className="font-bold text-slate-800">{programName}</p>
                <p className="text-slate-500">
                  <span className="font-semibold text-slate-700">{sectionName}</span>{semester && <> · Semester {semester}</>}
                </p>
                {week && (
                  <p className="text-[#E57D37] font-semibold text-[11px]">
                    {week.title || `Week ${week.week_number}`} ({week.start_date} → {week.end_date})
                  </p>
                )}
              </div>
            </div>

            {/* Timetable Matrix */}
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-slate-900 text-white">
                    <th className="border border-slate-800 p-2.5 font-bold uppercase tracking-wider text-[11px] w-28">
                      Day / Period
                    </th>
                    {periods.map((p) => (
                      <th
                        key={p.id}
                        className="border border-slate-800 p-2.5 text-center font-bold text-[11px]"
                      >
                        <div>{p.label}</div>
                        <div className="text-[9px] font-normal text-slate-300 mt-0.5">
                          {p.time}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {DAYS.map((day, idx) => (
                    <tr
                      key={day}
                      className={idx % 2 === 0 ? "bg-white" : "bg-slate-50/50"}
                    >
                      <td className="border border-slate-200 p-3 font-bold text-slate-800 bg-slate-100/70">
                        {day}
                      </td>
                      {periods.map((p) => {
                        const pNum = Number(String(p.id).replace(/[^0-9]/g, ""))
                        const slot = slots.find(
                          (s) =>
                            s.day === day &&
                            (s.period === p.id ||
                              Number(String(s.period).replace(/[^0-9]/g, "")) === pNum)
                        )
                        const assignedSubject = slot?.subject

                        if (!assignedSubject) {
                          return (
                            <td
                              key={p.id}
                              className="border border-slate-200 p-2 text-center text-slate-300 text-[10px]"
                            >
                              —
                            </td>
                          )
                        }

                        const isOnline = slot.delivery_mode === "ONLINE"
                        const isHybrid = slot.delivery_mode === "HYBRID"

                        return (
                          <td
                            key={p.id}
                            className="border border-slate-200 p-2.5 align-top bg-amber-50/20"
                          >
                            <div className="font-bold text-slate-900 text-[11px]">
                              {assignedSubject.code}
                            </div>
                            <div className="text-[10px] text-slate-600 line-clamp-1 mt-0.5">
                              {assignedSubject.name}
                            </div>
                            <div className="text-[10px] text-[#E57D37] font-medium mt-1">
                              👨‍🏫 {slot.faculty_name || assignedSubject.faculty_name || "Faculty"}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1 text-[9px]">
                              {slot.room && (
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                                  📍 {slot.room}
                                </span>
                              )}
                              {isOnline && (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800">
                                  🌐 Online
                                </span>
                              )}
                              {isHybrid && (
                                <span className="rounded bg-sky-100 px-1.5 py-0.5 font-semibold text-sky-800">
                                  🔄 Hybrid
                                </span>
                              )}
                            </div>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="mt-4 text-xs text-slate-500">{timeZone ? "Campus time · " + timeZone : "Campus time zone unavailable"}</p>
          </div>
        </div>
      </div>
    </dialog>
  )
}
