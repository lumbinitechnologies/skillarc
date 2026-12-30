import { useCurrentTime } from "@/hooks/use-current-time"
import type { AcademicOption } from "@/lib/academic-content-types"
import type { AttendancePeriodRead } from "@/modules/attendance/period-picker"
import { BookOpen, CalendarDays, Clock3, GraduationCap, Layers, Users } from "lucide-react"

interface Props {
  programs: AcademicOption[]
  sections: AcademicOption[]
  subjects: AcademicOption[]

  selectedProgram: string
  selectedSemester: string
  selectedSection: string
  selectedSubject: string
  selectedPeriod: string
  selectedDate: string

  setSelectedProgram: (v: string) => void
  setSelectedSemester: (v: string) => void
  setSelectedSection: (v: string) => void
  setSelectedSubject: (v: string) => void
  setSelectedPeriod: (v: string) => void
  setSelectedDate: (v: string) => void
  isCompact?: boolean
  maxDate?: string
  periodPicker?: {
    result: AttendancePeriodRead | null
    loading: boolean
    retry: () => void
  }
}

export default function AttendanceFilters({
  programs,
  sections,
  subjects,

  selectedProgram,
  selectedSemester,
  selectedSection,
  selectedSubject,
  selectedPeriod,
  selectedDate,

  setSelectedProgram,
  setSelectedSemester,
  setSelectedSection,
  setSelectedSubject,
  setSelectedPeriod,
  setSelectedDate,
  maxDate,
  periodPicker,
}: Props) {
  const currentTime = useCurrentTime()
  const periodResult = periodPicker?.result
  const periodOptions = periodResult && "options" in periodResult ? periodResult.options : null
  const filteredSections = sections.filter((s) => {
    if (!selectedSemester) return false

    return (
      String(s.semester) === selectedSemester &&
      (!selectedProgram || s.program_id === selectedProgram)
    )
  })

  const filteredSubjects = subjects.filter((s) => {
    if (!selectedSemester) return false

    return String(s.semester) === selectedSemester
  })

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
      {/* 1. Program */}
      <div className="space-y-1.5">
        <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
          <GraduationCap size={13} className="text-[#6C63FF]" /> Program
        </label>
        <select
          aria-label="Program"
          value={selectedProgram}
          onChange={(e) => setSelectedProgram(e.target.value)}
          className="w-full rounded-2xl border border-slate-200 bg-white/90 px-3 py-2.5 text-xs font-semibold text-slate-800 outline-none transition hover:border-slate-300 focus:border-[#6C63FF] focus:ring-2 focus:ring-indigo-100 shadow-2xs"
        >
          <option value="">All programs</option>
          {programs.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {/* 2. Semester */}
      <div className="space-y-1.5">
        <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
          <Layers size={13} className="text-[#6C63FF]" /> Semester
        </label>
        <select
          aria-label="Semester"
          value={selectedSemester}
          onChange={(e) => setSelectedSemester(e.target.value)}
          className="w-full rounded-2xl border border-slate-200 bg-white/90 px-3 py-2.5 text-xs font-semibold text-slate-800 outline-none transition hover:border-slate-300 focus:border-[#6C63FF] focus:ring-2 focus:ring-indigo-100 shadow-2xs"
        >
          <option value="">Select semester</option>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((sem) => (
            <option key={sem} value={String(sem)}>
              Semester {sem}
            </option>
          ))}
        </select>
      </div>

      {/* 3. Section */}
      <div className="space-y-1.5">
        <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
          <Users size={13} className="text-[#6C63FF]" /> Section
        </label>
        <select
          aria-label="Section"
          value={selectedSection}
          onChange={(e) => setSelectedSection(e.target.value)}
          className="w-full rounded-2xl border border-slate-200 bg-white/90 px-3 py-2.5 text-xs font-semibold text-slate-800 outline-none transition hover:border-slate-300 focus:border-[#6C63FF] focus:ring-2 focus:ring-indigo-100 shadow-2xs"
        >
          <option value="">Select section</option>
          {filteredSections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>

      {/* 4. Subject */}
      <div className="space-y-1.5">
        <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
          <BookOpen size={13} className="text-[#6C63FF]" /> Subject
        </label>
        <select
          aria-label="Subject"
          value={selectedSubject}
          onChange={(e) => setSelectedSubject(e.target.value)}
          className="w-full rounded-2xl border border-slate-200 bg-white/90 px-3 py-2.5 text-xs font-semibold text-slate-800 outline-none transition hover:border-slate-300 focus:border-[#6C63FF] focus:ring-2 focus:ring-indigo-100 shadow-2xs truncate"
        >
          <option value="">Select subject</option>
          {filteredSubjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.code ? `${s.code} • ` : ""}{s.name}
            </option>
          ))}
        </select>
      </div>

      {/* 5. Period */}
      {!periodPicker && <div className="space-y-1.5">
        <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
          <Clock3 size={13} className="text-[#6C63FF]" /> Period
        </label>
        <select
          aria-label="Period"
          value={selectedPeriod}
          onChange={(e) => setSelectedPeriod(e.target.value)}
          className="w-full rounded-2xl border border-slate-200 bg-white/90 px-3 py-2.5 text-xs font-semibold text-slate-800 outline-none transition hover:border-slate-300 focus:border-[#6C63FF] focus:ring-2 focus:ring-indigo-100 shadow-2xs"
        >
          <option value="">Select period</option>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((p) => (
            <option key={p} value={String(p)}>
              Period {p}
            </option>
          ))}
        </select>
      </div>}

      {/* 6. Date */}
      <div className="space-y-1.5">
        <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
          <CalendarDays size={13} className="text-[#6C63FF]" /> Date
        </label>
        <input
          type="date"
          aria-label="Class date"
          value={selectedDate}
          max={maxDate ?? (currentTime ? new Date(currentTime).toISOString().slice(0, 10) : undefined)}
          onChange={(e) => setSelectedDate(e.target.value)}
          className="w-full rounded-2xl border border-slate-200 bg-white/90 px-3 py-2 text-xs font-semibold text-slate-800 outline-none transition hover:border-slate-300 focus:border-[#6C63FF] focus:ring-2 focus:ring-indigo-100 shadow-2xs"
        />
      </div>

      {periodPicker && (
        <fieldset className="space-y-3 sm:col-span-2 md:col-span-3 lg:col-span-6">
          <legend className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-700">
            <Clock3 size={13} className="text-[#6C63FF]" /> Period
          </legend>
          {periodPicker.loading && <p role="status" className="text-xs text-slate-600">Loading periods…</p>}
          {!periodPicker.loading && !periodPicker.result && (
            <p className="text-xs text-slate-600">Select a section, subject and date.</p>
          )}
          {periodPicker.result && "error" in periodPicker.result && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <p role="status" className="text-slate-700">{periodPicker.result.error}</p>
              <button type="button" onClick={periodPicker.retry} className="font-semibold text-indigo-700 underline">
                Retry periods
              </button>
            </div>
          )}
          {periodOptions && (
            <>
              {periodResult && "notice" in periodResult && periodResult.notice && <p className="text-xs text-slate-600">{periodResult.notice}</p>}
              {[true, false].map(scheduled => {
                const options = periodOptions.filter(option => option.scheduled === scheduled)
                return options.length > 0 && (
                  <div key={String(scheduled)} className="space-y-1.5">
                    <p className="text-xs font-semibold text-slate-700">{scheduled ? "Scheduled periods" : "Extra periods"}</p>
                    <div className="flex flex-wrap gap-2">
                      {options.map(({ period, time }) => (
                        <button
                          key={period}
                          type="button"
                          aria-pressed={selectedPeriod === String(period)}
                          onClick={() => setSelectedPeriod(String(period))}
                          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-800 focus-visible:ring-2 focus-visible:ring-indigo-500 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50"
                        >
                          Period {period}<span className="block text-slate-600">{time ?? "Time unavailable"}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </>
          )}
        </fieldset>
      )}
    </div>
  )
}