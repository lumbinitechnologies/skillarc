"use client"

import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core"
import { useState } from "react"
import type { Slot, Subject } from "@/modules/timetable/types/timetable.types"
import type { TimetableOptions } from "@/modules/timetable/context/timetable-context"
import SlotDialog from "@/modules/timetable/components/slot-dialog"
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors } from "@dnd-kit/core"
import { TimetableProvider, useTimetable } from "@/modules/timetable/context/timetable-context"
import SubjectPanel from "@/modules/timetable/components/subject-panel"
import TimetableGrid from "@/modules/timetable/components/timetable-grid"
import FacultyPanel from "@/modules/timetable/components/faculty-panel"
import WeekManagerBar from "@/modules/timetable/components/week-manager-bar"
import ClashInspectorModal from "@/modules/timetable/components/clash-inspector-modal"
import TimetablePrintModal from "@/modules/timetable/components/timetable-print-modal"
import { AlertTriangle, ShieldCheck, Printer, RefreshCw } from "lucide-react"

const font = "'Plus Jakarta Sans', 'Inter', sans-serif"

const DRAG_COLORS: Record<string, { bg: string; border: string; text: string }> = {
  DAA:       { bg: "#dbeafe", border: "#bfdbfe", text: "#1d4ed8" },
  DCN:       { bg: "#ede9fe", border: "#ddd6fe", text: "#6d28d9" },
  WT:        { bg: "#fef3c7", border: "#fde68a", text: "#b45309" },
  TOC:       { bg: "#ffedd5", border: "#fed7aa", text: "#c2410c" },
  "OE I":    { bg: "#d1fae5", border: "#a7f3d0", text: "#065f46" },
  "P&T":     { bg: "#fce7f3", border: "#fbcfe8", text: "#9d174d" },
  TDPCL:     { bg: "#ccfbf1", border: "#99f6e4", text: "#0f766e" },
  BSBHRM613: { bg: "#ede9fe", border: "#c4b5fd", text: "#3730a3" },
  BSBLDR811: { bg: "#e0e7ff", border: "#c7d2fe", text: "#1e1b4b" },
  TAELED803: { bg: "#ccfbf1", border: "#99f6e4", text: "#115e59" },
}
const DEFAULT_DRAG = { bg: "#dbeafe", border: "#bfdbfe", text: "#1d4ed8" }

function DragPreview({ subject }: { subject: Subject }) {
  const c = DRAG_COLORS[subject.code] ?? DEFAULT_DRAG

  return (
    <div
      style={{
        backgroundColor: c.bg,
        border: `1px solid ${c.border}`,
        borderRadius: 12,
        padding: "10px 12px",
        width: 176,
        boxShadow: "0 20px 40px rgba(0,0,0,0.15)",
        transform: "rotate(2deg)",
        fontFamily: font,
      }}
    >
      <p style={{ fontWeight: 700, fontSize: 12, color: c.text }}>{subject.code}</p>
      <p style={{ fontSize: 10, color: "#6b7280", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {subject.name}
      </p>
      {subject.faculty_name && (
        <p style={{ fontSize: 10, color: "#9ca3af", marginTop: 2 }}>{subject.faculty_name}</p>
      )}
    </div>
  )
}

interface Props extends TimetableOptions {
  campus: {name:string;academic_time_zone:string|null}
  sectionName:string
  programName:string
}

function Builder({campus,sectionName,programName,semester}:Props) {
  const { loading, loadError, scanError, multiWeekEnabled, selectedWeek, clashes, scanClashes,
    isScanningClashes, slots, periods, assignments } = useTimetable()
  const [activeSubject, setActiveSubject] = useState<Subject | null>(null)
  const [pendingDrop, setPendingDrop] = useState<Slot | null>(null)
  const [notice,setNotice] = useState("")
  const [isClashModalOpen, setIsClashModalOpen] = useState(false)
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false)

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 3 },
    })
  )

  function getSubjectFromActive(active: DragStartEvent["active"]): Subject | null {
    const current = active.data.current as { subject?: Subject } & Partial<Subject> | undefined
    if (!current) return null
    return current.subject ?? ("id" in current && "code" in current && "name" in current ? current as Subject : null)
  }

  function handleDragStart(event: DragStartEvent) {
    const subject = getSubjectFromActive(event.active)
    if (subject) setActiveSubject(subject)
  }

  function handleDragEnd(event: DragEndEvent) {
    const { over, active } = event
    setActiveSubject(null)

    if (!over) return

    const subject = getSubjectFromActive(active)
    if (!subject) return

    const [day, period] = (over.id as string).split("-")
    if (!day || !period) return

    openClass(day, period, subject)
  }

  function openClass(day:string,period:string,subject?:Subject) {
    if (loading) return
    setNotice("")
    const old = slots.find(slot=>slot.day===day && slot.period===period)
    const current = subject ?? old?.subject
    const staff = assignments.filter(row=>row.subject_id===current?.id)
    const same = old && current?.id===old.subject?.id
    setPendingDrop({
      ...old,day,period,subject:current,week_id:selectedWeek?.id ?? null,
      faculty_id:same ? old.faculty_id : staff.length===1 ? staff[0].id : null,
    })
  }

  if (loadError) return <p role="alert" className="p-6">{loadError}</p>
  if (loading) return <p role="status" className="p-6">Loading timetable…</p>

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#f8fafc", padding: 24, fontFamily: font }}>
      <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        {/* Multi-week bar if enabled */}
        {multiWeekEnabled && (
          <div style={{ marginBottom: 16 }}>
            <WeekManagerBar />
          </div>
        )}

        <p role="status" className="mb-2 text-sm text-emerald-800">{notice}</p>
        {scanError && <p role="alert">Unable to check visible schedule conflicts. Re-scan to retry.</p>}
        {/* Top Control Toolbar */}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              onClick={() => setIsClashModalOpen(true)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "8px 14px",
                borderRadius: 12,
                fontSize: 12,
                fontWeight: 700,
                border: clashes.length > 0 ? "1px solid #fecaca" : "1px solid #bbf7d0",
                backgroundColor: clashes.length > 0 ? "#fef2f2" : "#f0fdf4",
                color: clashes.length > 0 ? "#b91c1c" : "#15803d",
                cursor: "pointer",
                boxShadow: "0 1px 2px rgba(0,0,0,0.04)",
              }}
            >
              {clashes.length > 0 ? <AlertTriangle size={15} /> : <ShieldCheck size={15} />}
              <span>
                {scanError ? "Scan unavailable" : isScanningClashes ? "Checking…" : clashes.length === 0 ? "No visible conflicts" : `${clashes.length} ${clashes.length === 1 ? "Clash" : "Clashes"} Detected`}
              </span>
            </button>

            <button
              onClick={() => scanClashes()}
              disabled={isScanningClashes}
              title="Re-scan for schedule clashes"
              style={{
                padding: "8px",
                borderRadius: 12,
                border: "1px solid #e2e8f0",
                backgroundColor: "#ffffff",
                color: "#64748b",
                cursor: "pointer",
              }}
            >
              <RefreshCw size={14} className={isScanningClashes ? "animate-spin" : ""} />
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              onClick={event => { event.currentTarget.focus(); setIsPrintModalOpen(true) }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "8px 14px",
                borderRadius: 12,
                fontSize: 12,
                fontWeight: 700,
                backgroundColor: "#ffffff",
                border: "1px solid #cbd5e1",
                color: "#334155",
                cursor: "pointer",
                boxShadow: "0 1px 2px rgba(0,0,0,0.04)",
              }}
            >
              <Printer size={15} className="text-[#6C63FF]" /> Export & Print
            </button>
          </div>
        </div>

        <div className="grid items-start gap-4 xl:grid-cols-[190px_minmax(0,1fr)_180px]">
          {/* Left panel: Subjects */}
          <SubjectPanel />

          {/* Center: Grid */}
          <TimetableGrid onEdit={openClass} />

          {/* Right panel: Faculty workload */}
          <FacultyPanel />
        </div>

        {/* Drag preview */}
        <DragOverlay dropAnimation={null}>
          {activeSubject ? <DragPreview subject={activeSubject} /> : null}
        </DragOverlay>

        {/* Assign Slot Details modal */}
        {pendingDrop && (
          <SlotDialog initial={pendingDrop} onClose={message=>{setPendingDrop(null); setNotice(message ?? "")}} />
        )}

        {/* Clash Inspector Modal */}
        <ClashInspectorModal
          open={isClashModalOpen}
          onClose={() => setIsClashModalOpen(false)}
          clashes={clashes}
          isScanning={isScanningClashes}
          onRefresh={scanClashes}
        />

        {/* Timetable Print Modal */}
        <TimetablePrintModal
          open={isPrintModalOpen}
          onClose={() => setIsPrintModalOpen(false)}
          institutionName={campus?.name}
          timeZone={campus?.academic_time_zone ?? null}
          programName={programName}
          sectionName={sectionName}
          semester={semester || 1}
          week={selectedWeek}
          slots={slots}
          periods={periods}
        />
      </DndContext>
    </div>
  )
}

export default function TimetableBuilder(props:Props) {
  return <TimetableProvider {...props}><Builder {...props} /></TimetableProvider>
}
