"use client"


import { createContext, useContext, useEffect, useState, useCallback, useRef } from "react"
import { Subject, Faculty, Slot, TimetableWeek, AcademicEvent, TimetableClash } from "../types/timetable.types"
import { timetableService } from "../services/timetableService"
import { clashDetectionService } from "../services/clashDetectionService"
import { startClientTiming } from "@/lib/client-perf"

interface TimetableContextType {
  loading: boolean
  multiWeekEnabled: boolean
  subjects: Subject[]
  faculty: Faculty[]
  assignments: Array<Faculty & {subject_id:string}>
  loadError: string
  scanError: boolean
  slots: Slot[]
  periods: Array<{ id: string; label: string; time: string }>
  institutionId: string | null
  sectionId: string | null
  semester: string | null
  programId: string | null
  weeks: TimetableWeek[]
  selectedWeek: TimetableWeek | null
  academicEvents: AcademicEvent[]
  clashes: TimetableClash[]
  isScanningClashes: boolean
  setSelectedWeek: (week: TimetableWeek | null) => void
  reloadWeeks: () => Promise<void>
  reloadSlots: () => Promise<void>
  scanClashes: () => Promise<void>
  saveSlot: (slot: Slot, remove: boolean) => Promise<void>
}

export interface TimetableOptions {
  semester: string
  sectionId: string
  programId: string
  institutionId: string
  multiWeekEnabled: boolean
  timings: Array<{id:string; label:string; time:string}>
  academicEvents: AcademicEvent[]
}

interface TimetableProviderProps extends TimetableOptions {
  children: React.ReactNode
}

const TimetableContext = createContext<TimetableContextType | null>(null)

export function TimetableProvider({
  children,
  semester,
  sectionId,
  programId,
  institutionId,
  multiWeekEnabled,
  timings,
  academicEvents,
}: TimetableProviderProps) {
  const [loadError, setLoadError] = useState("")
  const [scanError, setScanError] = useState(false)
  const requests = useRef({ slots: 0, scans: 0 })
  const [loading, setLoading] = useState(true)
  const [assignments,setAssignments] = useState<Array<Faculty & {subject_id:string}>>([])
  const faculty = [...new Map(assignments.map(item=>[item.id,item])).values()]
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [slots, setSlots] = useState<Slot[]>([])
  const [weeks, setWeeks] = useState<TimetableWeek[]>([])
  const [selectedWeek, setSelectedWeek] = useState<TimetableWeek | null>(null)
  const [clashes, setClashes] = useState<TimetableClash[]>([])
  const [isScanningClashes, setIsScanningClashes] = useState(false)
  const periods = timings.length ? timings : [
    { id: "P1", label: "Period 1", time: "8:45 – 9:45" },
    { id: "P2", label: "Period 2", time: "9:45 – 10:45" },
    { id: "P3", label: "Period 3", time: "11:00 – 12:00" },
    { id: "P4", label: "Period 4", time: "12:00 – 1:00" },
    { id: "P5", label: "Period 5", time: "2:00 – 3:00" },
  ]
  const selectedWeekId = selectedWeek?.id ?? null
  const [loadedWeek,setLoadedWeek] = useState<string | null>(null)
  const switching = loadedWeek !== selectedWeekId

  const scanClashes = useCallback(async () => {
    const key = ++requests.current.scans
    setIsScanningClashes(true)
    try {
      const found = await clashDetectionService.scanInstitutionClashes(institutionId, selectedWeekId, multiWeekEnabled)
      if (key === requests.current.scans) {
        setClashes(found)
        setScanError(false)
      }
    } catch {
      if (key === requests.current.scans) setScanError(true)
    } finally {
      if (key === requests.current.scans) setIsScanningClashes(false)
    }
  },[institutionId,selectedWeekId,multiWeekEnabled])

  const reloadWeeks = useCallback(async () => {
    if (!multiWeekEnabled) return
    const published = await timetableService.getWeeks(institutionId,sectionId,Number(semester))
    setWeeks(published)
    setSelectedWeek(prev=>published.find(w=>w.id===prev?.id) ?? published[0] ?? null)
  },[institutionId,sectionId,semester,multiWeekEnabled])

  // Load initial timetable data scoped to selected Program / Department
  useEffect(() => {
    let alive = true
    async function load() {
      const finishTiming = startClientTiming("dashboard.timetable.initialize")
      try {
        setLoading(true)

        if (!semester || !sectionId) {
          setSubjects([])
          setAssignments([])
          setSlots([])
          setWeeks([])
          setSelectedWeek(null)
          setClashes([])
          return
        }

        const [subs, staff, published] = await Promise.all([
          timetableService.getSubjects(institutionId, Number(semester), programId),
          timetableService.getFaculty(institutionId, sectionId),
          multiWeekEnabled ? timetableService.getWeeks(institutionId,sectionId,Number(semester)) : [],
        ])
        if (!alive) return
        setSubjects(subs)
        setAssignments(staff)
        setWeeks(published)
        setSelectedWeek(published[0] ?? null)
        setLoading(false)
      } catch {
        if (alive) setLoadError("The timetable could not be loaded. Please reload.")
      } finally {
        finishTiming()
      }
    }
    void load()
    return () => { alive=false }
  }, [semester, sectionId, programId, institutionId, multiWeekEnabled])

  const reloadSlots = useCallback(async () => {
    const key = ++requests.current.slots
    try {
      const fetched = await timetableService.getSlots(institutionId,sectionId,Number(semester),selectedWeekId)
      if (key !== requests.current.slots) return
      setSlots(fetched)
      setLoadedWeek(selectedWeekId)
      setLoadError("")
      void scanClashes()
    } catch {
      if (key === requests.current.slots) setLoadError("Unable to refresh saved classes. Please reload before making changes.")
    }
  }, [institutionId,sectionId,semester,selectedWeekId,scanClashes])

  const [ready,setReady] = useState(false)
  useEffect(() => {
    if (loading) return
    let alive = true
    const pending = requests.current
    void reloadSlots().then(() => { if (alive) setReady(true) })
    return () => {
      alive = false
      pending.slots++
      pending.scans++
    }
  }, [loading,reloadSlots])

  async function saveSlot(slot: Slot, remove: boolean) {
    if (!ready || switching || loadError || slot.week_id !== selectedWeekId) {
      throw new Error("Timetable changed. Reload before saving.")
    }
    await timetableService.saveSlot(sectionId, Number(semester), slot, remove)
    await reloadSlots()
  }

  return (
    <TimetableContext.Provider
      value={{
        loading: loading || switching || !ready,
        loadError,
        scanError,
        assignments,
        multiWeekEnabled,
        subjects,
        faculty,
        slots,
        periods,
        institutionId,
        sectionId: sectionId ?? null,
        semester: semester ?? null,
        programId: programId ?? null,
        weeks,
        selectedWeek,
        academicEvents,
        clashes,
        isScanningClashes,
        setSelectedWeek,
        reloadWeeks,
        reloadSlots,
        scanClashes,
        saveSlot,
      }}
    >
      {children}
    </TimetableContext.Provider>
  )
}

export function useTimetable() {
  const context = useContext(TimetableContext)
  if (!context) {
    throw new Error("useTimetable must be used within a TimetableProvider")
  }
  return context
}
