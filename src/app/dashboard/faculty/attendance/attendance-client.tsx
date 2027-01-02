"use client"

import { isPortrait } from "@/modules/account/picture-address"
import { useLocalStorageValue } from "@/hooks/use-local-storage-value"


import { useCurrentTime } from "@/hooks/use-current-time"


import type { AcademicOption, AttendanceStudent, LeaveApplication } from "@/lib/academic-content-types"


import { useEffect, useMemo, useState } from "react"
import {
  Save,
  Printer,
  FileText,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Clock,
  Calendar,
  Check,
  X,
  UserRound,
  Sparkles,
  Filter,
} from "lucide-react"
import AttendanceFilters from "@/modules/attendance/components/AttendanceFilters"
import { academicTimeContext } from "@/lib/academic-time-zone"
import { attendancePeriodNumber, type AttendancePeriodRead } from "@/modules/attendance/period-picker"
import AttendanceTable from "@/modules/attendance/components/AttendanceTable"
import AttendancePrintModal from "@/modules/attendance/components/AttendancePrintModal"
import { RegisterNotice, useAttendanceRegister } from "@/modules/attendance/register"
import { getRegisterSetupAction, reviewLeaveApplicationAction } from "./actions"

const EMPTY_DEFAULT_OPTIONS: [] = []

interface Props {
  facultyId: string
  institutionId: string
  academicTimeZone: string | null
  initialDate: string
  programs: AcademicOption[]
  sections: AcademicOption[]
  subjects: AcademicOption[]
  mayReviewLeave: boolean
  initialLeaveApplications?: LeaveApplication[]
}

export default function AttendanceClient({
  facultyId,
  institutionId,
  academicTimeZone,
  initialDate,
  programs,
  sections,
  subjects,
  mayReviewLeave,
  initialLeaveApplications = EMPTY_DEFAULT_OPTIONS,
}: Props) {
  const [activeTab, setActiveTab] = useState<"attendance" | "leaves">("attendance")
  const [leaveApplications, setLeaveApplications] = useState<LeaveApplication[]>(initialLeaveApplications)
  const [leaveFilter, setLeaveFilter] = useState<"ALL" | "PENDING" | "APPROVED" | "REJECTED">("PENDING")
  const [isReviewingLeaveId, setIsReviewingLeaveId] = useState<string | null>(null)

  const [selectedProgram, setSelectedProgram] = useState("")
  const [selectedSemester, setSelectedSemester] = useState("")
  const [selectedSection, setSelectedSection] = useState("")
  const [selectedSubject, setSelectedSubject] = useState("")
  const [selectedPeriod, setSelectedPeriod] = useState("")
  const [selectedDate, setSelectedDate] = useState(initialDate)
  const [periodAttempt, setPeriodAttempt] = useState(0)
  const [periodRead, setPeriodRead] = useState<{ key: string; result: AttendancePeriodRead; roster?: AttendanceStudent[] } | null>(null)
  const validSection = sections.some(section =>
    section.id === selectedSection && String(section.semester) === selectedSemester &&
    (!selectedProgram || section.program_id === selectedProgram))
  const validSubject = subjects.some(subject =>
    subject.id === selectedSubject && String(subject.semester) === selectedSemester)
  const storageKey = `faculty-attendance-session:${institutionId}:${facultyId}`
  const savedSession = useLocalStorageValue(storageKey)
  const [restoredKey, setRestoredKey] = useState<string | null>(null)
  const setupReady = restoredKey === storageKey
  const periodKey = setupReady && validSection && validSubject && selectedDate
    ? JSON.stringify([selectedSection, selectedSubject, selectedDate, periodAttempt])
    : null
  const periodResult = periodKey && periodRead?.key === periodKey ? periodRead.result : null
  const period = attendancePeriodNumber(selectedPeriod)
  const validPeriod = periodResult && "options" in periodResult &&
    periodResult.options.some(option => option.period === period) ? period : null

  const register = useAttendanceRegister(selectedSection, selectedSubject, selectedDate, validPeriod, periodAttempt)
  const { attendance, notes, sessionNotes, setSessionNotes, isSaving, studentCumulativeRates,
    handleStatusChange, handleNoteChange } = register

  function resetPeriod() {
    setSelectedPeriod("")
    setPeriodAttempt(attempt => attempt + 1)
  }

  useEffect(() => {
    if (!periodKey) return

    let active = true
    getRegisterSetupAction(selectedSection, selectedSubject, selectedDate)
      .then(({ result, roster }) => {
        if (active) setPeriodRead({ key: periodKey, result, roster })
      })
      .catch(() => {
        if (active) setPeriodRead({ key: periodKey, result: { error: "Period options could not be loaded. Try again." } })
      })
    return () => { active = false }
  }, [periodKey, selectedSection, selectedSubject, selectedDate])
  const [isSetupCollapsed, setIsSetupCollapsed] = useState(false)
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false)

  const preview = periodKey && periodRead?.key === periodKey ? periodRead.roster ?? [] : []
  const filteredStudents = validPeriod === null ? preview : register.roster

  const markedCount = Object.keys(attendance).length
  const totalStudents = filteredStudents.length
  const completionPercent = totalStudents ? Math.round((markedCount / totalStudents) * 100) : 0
  const presentCount = Object.values(attendance).filter((value) => value === "Present").length
  const absentCount = Object.values(attendance).filter((value) => value === "Absent").length
  const lateCount = Object.values(attendance).filter((value) => value === "Late").length
  const approvedAbsenceCount = Object.values(attendance).filter((value) => value === "Approved Absence").length

  if (savedSession !== undefined && restoredKey !== storageKey) {
    setRestoredKey(storageKey)
    try {
      const value: unknown = savedSession ? JSON.parse(savedSession) : null
      if (value && typeof value === "object") {
        const parsed = value as Record<string, unknown>
        if (typeof parsed.selectedSemester === "string") setSelectedSemester(parsed.selectedSemester)
        if (typeof parsed.selectedProgram === "string") setSelectedProgram(parsed.selectedProgram)
        if (typeof parsed.selectedSection === "string") setSelectedSection(parsed.selectedSection)
        if (typeof parsed.selectedSubject === "string") setSelectedSubject(parsed.selectedSubject)
        if (typeof parsed.selectedPeriod === "string") setSelectedPeriod(parsed.selectedPeriod)
        if (typeof parsed.selectedDate === "string") setSelectedDate(parsed.selectedDate)
      }
    } catch { /* Ignore an invalid local draft; never change hosted data. */ }
  }

  useEffect(() => {
    if (typeof window === "undefined" || restoredKey !== storageKey) return

    const payload = {
      selectedProgram,
      selectedSemester,
      selectedSection,
      selectedSubject,
      selectedPeriod,
      selectedDate,
    }

    try { window.localStorage.setItem(storageKey, JSON.stringify(payload)) }
    catch { /* The current register remains usable without local storage. */ }
  }, [restoredKey, storageKey, selectedDate, selectedPeriod, selectedProgram, selectedSection, selectedSemester, selectedSubject])

  const [resetInputs0, setResetInputs0] = useState<readonly unknown[] | null>(null)
  const nextResetInputs0 = [sections, selectedSemester]
  if (resetInputs0 === null || nextResetInputs0.some((value, index) => !Object.is(value, resetInputs0[index]))) {
    setResetInputs0(nextResetInputs0)

    if (!selectedSemester && sections.length) {
      setSelectedSemester(String(sections[0].semester))
    }

  }

  const [resetInputs1, setResetInputs1] = useState<readonly unknown[] | null>(null)
  const nextResetInputs1 = [selectedSemester, selectedSubject, subjects]
  if (resetInputs1 === null || nextResetInputs1.some((value, index) => !Object.is(value, resetInputs1[index]))) {
    setResetInputs1(nextResetInputs1)

    const semesterSubjects = subjects.filter(
      (subject) => !selectedSemester || String(subject.semester) === selectedSemester
    )

    if (!selectedSubject && semesterSubjects.length) {
      setSelectedSubject(semesterSubjects[0].id)
    }

  }

  const [previousSource0, setPreviousSource0] = useState<readonly unknown[] | null>(null)
  const nextSource0 = [sections, selectedProgram, selectedSection, selectedSemester]
  if (previousSource0 === null || nextSource0.some((value, index) => !Object.is(value, previousSource0[index]))) {
    setPreviousSource0(nextSource0)
    ;(() => {
    const availableSections = sections.filter((section) => {
      const matchesSemester = !selectedSemester || String(section.semester) === selectedSemester
      const matchesProgram = !selectedProgram || section.program_id === selectedProgram
      return matchesSemester && matchesProgram
    })

    if (!selectedSection && availableSections.length) {
      setSelectedSection(availableSections[0].id)
    }
  })()
  }

  const attendanceNow = useCurrentTime()
  const currentDate = attendanceNow ? new Date(attendanceNow) : null
  const todayIso = currentDate
    ? academicTimeContext(academicTimeZone, currentDate).today ?? currentDate.toISOString().slice(0, 10)
    : initialDate
  const isFutureDate = selectedDate > todayIso

  const pendingLeavesCount = useMemo(
    () => leaveApplications.filter((l) => l.status === "PENDING").length,
    [leaveApplications]
  )

  const approvedLeavesCount = useMemo(
    () => leaveApplications.filter((l) => l.status === "APPROVED").length,
    [leaveApplications]
  )

  const rejectedLeavesCount = useMemo(
    () => leaveApplications.filter((l) => l.status === "REJECTED").length,
    [leaveApplications]
  )

  const filteredLeaves = useMemo(() => {
    return leaveApplications.filter((l) => {
      if (leaveFilter === "ALL") return true
      return l.status === leaveFilter
    })
  }, [leaveApplications, leaveFilter])

  const [reviewFeedback, setReviewFeedback] = useState<string | null>(null)
  const handleReviewLeave = async (leaveId: string, status: "APPROVED" | "REJECTED") => {
    setReviewFeedback(null)
    setIsReviewingLeaveId(leaveId)
    const res = await reviewLeaveApplicationAction({ leaveId, status })
    setIsReviewingLeaveId(null)
    if (res.success) {
      setLeaveApplications((prev) =>
        prev.map((l) =>
          l.id === leaveId
            ? { ...l, status, approved_at: new Date().toISOString() }
            : l
        )
      )
      setReviewFeedback(
        status === "APPROVED"
          ? "🎉 Leave application approved successfully."
          : "Leave application rejected."
      )
    } else {
      setReviewFeedback("Error reviewing leave application: " + res.error)
    }
  }

  return (
    <div className="space-y-6 font-sans">
      {/* ── HEADER BANNER ── */}
      <div className="flex flex-col gap-4 rounded-3xl border border-slate-200/80 bg-white p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-indigo-50 border border-indigo-200 px-3 py-0.5 text-[11px] font-extrabold uppercase tracking-[0.2em] text-[#6C63FF]">
              Faculty Attendance Desk
            </span>
          </div>
          <h1 className="mt-1.5 text-2xl sm:text-3xl font-extrabold text-slate-900 font-['Plus_Jakarta_Sans',sans-serif]">
            Attendance Center
          </h1>
          <p className="mt-1 max-w-2xl text-xs sm:text-sm text-slate-500">
            Mark session-level attendance, review leave and class totals, and print roll sheets.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-right">
            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Pending Requests</p>
            <p className="text-sm font-black text-emerald-900 font-['Plus_Jakarta_Sans',sans-serif]">
              {pendingLeavesCount} {pendingLeavesCount === 1 ? "Leave Application" : "Leave Applications"}
            </p>
          </div>
        </div>
      </div>

      {/* ── TOP NAV TABS ── */}
      <div className="flex gap-2 border-b border-slate-200 pb-2 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab("attendance")}
          className={`inline-flex items-center gap-2 rounded-2xl px-5 py-2.5 text-xs font-bold transition-all whitespace-nowrap ${
            activeTab === "attendance"
              ? "bg-[#6C63FF] text-white shadow-sm"
              : "bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 border border-slate-200/80"
          }`}
        >
          <FileText size={15} />
          Roll Call & Mark Attendance
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("leaves")}
          className={`inline-flex items-center gap-2 rounded-2xl px-5 py-2.5 text-xs font-bold transition-all whitespace-nowrap ${
            activeTab === "leaves"
              ? "bg-[#6C63FF] text-white shadow-sm"
              : "bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 border border-slate-200/80"
          }`}
        >
          <Calendar size={15} />
          Student Leave Requests
          {pendingLeavesCount > 0 && (
            <span className="rounded-full bg-amber-400 text-amber-950 px-2 py-0.5 text-[10px] font-extrabold ml-1">
              {pendingLeavesCount} Pending
            </span>
          )}
        </button>
      </div>

      {/* ── LEAVE APPLICATIONS REVIEW VIEW ── */}
      {activeTab === "leaves" && (
        <div className="space-y-5">
          {reviewFeedback && <p role="status">{reviewFeedback}</p>}
          <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 font-['Plus_Jakarta_Sans',sans-serif]">
                  Student Leave Applications
                </h2>
                <p className="text-xs text-slate-500">Review, approve, or reject student excused absence requests.</p>
              </div>

              {/* Status Filters */}
              <div className="flex flex-wrap gap-2">
                {[
                  { key: "PENDING", label: `Pending (${pendingLeavesCount})` },
                  { key: "APPROVED", label: `Approved (${approvedLeavesCount})` },
                  { key: "REJECTED", label: `Rejected (${rejectedLeavesCount})` },
                  { key: "ALL", label: `All (${leaveApplications.length})` },
                ].map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setLeaveFilter(f.key as typeof leaveFilter)}
                    className={`rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                      leaveFilter === f.key
                        ? "bg-indigo-600 text-white shadow-xs"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-5 space-y-3">
              {filteredLeaves.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-400">
                  No leave applications found under this filter.
                </div>
              ) : (
                filteredLeaves.map((leave) => {
                  const isPending = leave.status === "PENDING"
                  const isApproved = leave.status === "APPROVED"
                  const isRejected = leave.status === "REJECTED"
                  const isProcessing = isReviewingLeaveId === leave.id

                  return (
                    <div
                      key={leave.id}
                      className="rounded-2xl border border-slate-200/90 bg-slate-50/50 p-5 hover:bg-white hover:shadow-md transition-all space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 shrink-0 overflow-hidden rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-sm">
                            {isPortrait(leave.studentProfileImageUrl) ? (
                              <img
                                src={leave.studentProfileImageUrl}
                                alt={leave.studentName}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              leave.studentName?.charAt(0) || "S"
                            )}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="text-sm font-bold text-slate-900">{leave.studentName}</h3>
                              <span className="break-all text-[10px] font-mono px-2 py-0.5 rounded-md bg-slate-200 text-slate-700">
                                {leave.registrationNumber}
                              </span>
                              <span className="text-xs text-slate-500 font-medium">
                                Section: {leave.sectionName}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 mt-0.5">{leave.studentEmail}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 self-start sm:self-auto">
                          <span
                            className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold border ${
                              isApproved
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : isRejected
                                ? "bg-rose-50 text-rose-700 border-rose-200"
                                : "bg-amber-50 text-amber-700 border-amber-200"
                            }`}
                          >
                            {isApproved && <CheckCircle2 size={13} />}
                            {isRejected && <AlertCircle size={13} />}
                            {isPending && <Clock size={13} />}
                            {isApproved ? "Approved" : isRejected ? "Rejected" : "Pending Review"}
                          </span>
                        </div>
                      </div>

                      {/* Details Box */}
                      <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-800 flex items-center gap-1.5">
                            <Calendar size={13} className="text-indigo-600" />
                            Leave Duration: {leave.from_date} → {leave.to_date}
                          </span>
                          <span className="text-slate-400 text-[11px]">
                            Applied on {leave.created_at ? new Date(leave.created_at).toLocaleDateString() : "Date unavailable"}
                          </span>
                        </div>
                        <p className="text-slate-700">
                          <strong className="text-slate-900 font-semibold">Reason:</strong> {leave.reason}
                        </p>
                        {leave.notes && (
                          <p className="text-slate-600 bg-slate-50 p-2 rounded-lg border border-slate-100">
                            <strong className="text-slate-700 font-semibold">Student Notes:</strong> {leave.notes}
                          </p>
                        )}
                      </div>

                      {/* Action Buttons for Pending */}
                      {isPending && mayReviewLeave && !leave.identityResolved && (
                        <p className="text-xs text-amber-700">Student identity is unavailable. Refresh or contact an administrator before reviewing.</p>
                      )}
                      {isPending && mayReviewLeave && leave.identityResolved && (
                        <div className="flex items-center justify-end gap-2.5 pt-1">
                          <button
                            type="button"
                            disabled={isProcessing}
                            onClick={() => handleReviewLeave(leave.id, "REJECTED")}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition disabled:opacity-50"
                          >
                            <X size={14} />
                            {isProcessing ? "Processing..." : "Reject Leave"}
                          </button>
                          <button
                            type="button"
                            disabled={isProcessing}
                            onClick={() => handleReviewLeave(leave.id, "APPROVED")}
                            className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition shadow-xs disabled:opacity-50"
                          >
                            <Check size={14} />
                            {isProcessing ? "Processing..." : "Approve Leave"}
                          </button>
                        </div>
                      )}

                      {leave.approved_at && (
                        <div className="text-[11px] text-slate-400 text-right pt-1">
                          {isApproved ? "Approved on " : "Rejected on "}
                          {new Date(leave.approved_at).toLocaleDateString()}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── ROLL CALL VIEW ── */}
      {activeTab === "attendance" && (
        <>
          {/* ── TOP CLASS & SESSION SELECTOR BAR ── */}
          <div className="rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-800 font-['Plus_Jakarta_Sans',sans-serif]">
                  Class & Session Setup
                </h2>
                {selectedProgram && selectedSemester && selectedSection && (
                  <span className="rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                    {sections.find((s) => s.id === selectedSection)?.name || "Section"} · {subjects.find((sub) => sub.id === selectedSubject)?.code || "Subject"}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsSetupCollapsed((prev) => !prev)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100 transition"
              >
                {isSetupCollapsed ? "Edit Setup ▼" : "Collapse ▲"}
              </button>
            </div>

            {!isSetupCollapsed && (
              <fieldset disabled={!setupReady} aria-busy={!setupReady} className="min-w-0">
              <AttendanceFilters
                programs={programs}
                sections={sections}
                subjects={subjects}
                selectedProgram={selectedProgram}
                selectedSemester={selectedSemester}
                selectedSection={selectedSection}
                selectedSubject={selectedSubject}
                selectedPeriod={validPeriod === null ? "" : String(validPeriod)}
                selectedDate={selectedDate}
                setSelectedProgram={value => {
                  setSelectedProgram(value)
                  setSelectedSection("")
                  resetPeriod()
                }}
                setSelectedSemester={value => {
                  setSelectedSemester(value)
                  setSelectedSection("")
                  setSelectedSubject("")
                  resetPeriod()
                }}
                setSelectedSection={value => {
                  setSelectedSection(value)
                  resetPeriod()
                }}
                setSelectedSubject={value => {
                  setSelectedSubject(value)
                  resetPeriod()
                }}
                setSelectedPeriod={value => {
                  if (value !== selectedPeriod) {
                    setSelectedPeriod(value)
                  }
                }}
                setSelectedDate={value => {
                  setSelectedDate(value)
                  resetPeriod()
                }}
                periodPicker={{
                  result: periodResult,
                  loading: Boolean(periodKey && !periodResult),
                  retry: () => setPeriodAttempt(attempt => attempt + 1),
                }}
                maxDate={todayIso}
              />
              </fieldset>
            )}
          </div>

      <RegisterNotice register={register} />
      <fieldset disabled={!register.enabled || isFutureDate} aria-label="Attendance records" className="grid min-w-0 grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Students Roster (8 cols) */}
        <div className="lg:col-span-8 space-y-6">
          <AttendanceTable
            students={filteredStudents}
            attendance={attendance}
            notes={notes}
            showAdvisories={register.showAdvisories}
            studentAttendanceRates={studentCumulativeRates}
            onStatusChange={handleStatusChange}
            onNoteChange={handleNoteChange}
            onPrint={() => setIsPrintModalOpen(true)}
          />
        </div>

        {/* Right: Session Summary & Actions (4 cols) */}
        <div className="lg:col-span-4 space-y-6 lg:sticky lg:top-6">
          <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h2 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider font-['Plus_Jakarta_Sans',sans-serif]">
                Session Summary
              </h2>
              <div className="rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 text-xs font-black text-emerald-700">
                {completionPercent}% marked
              </div>
            </div>

            {/* Live Progress Bar & Counter */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span className="font-semibold">Students in Roster</span>
                <span className="font-bold text-slate-900 font-['Space_Grotesk'] text-sm">{totalStudents}</span>
              </div>
              <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden border border-slate-200/60">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-300"
                  style={{ width: `${completionPercent}%` }}
                />
              </div>
            </div>

            {/* 4 Attendance Metric Chips */}
            <div className="grid grid-cols-2 gap-2.5 text-center pt-1">
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200/80 p-3 text-emerald-900">
                <div className="text-2xl font-black font-['Space_Grotesk'] text-emerald-700">{presentCount}</div>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-800 mt-0.5">Present</div>
              </div>
              <div className="rounded-2xl bg-rose-50 border border-rose-200/80 p-3 text-rose-900">
                <div className="text-2xl font-black font-['Space_Grotesk'] text-rose-700">{absentCount}</div>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-rose-800 mt-0.5">Absent</div>
              </div>
              <div className="rounded-2xl bg-amber-50 border border-amber-200/80 p-3 text-amber-900">
                <div className="text-2xl font-black font-['Space_Grotesk'] text-amber-700">{lateCount}</div>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-amber-800 mt-0.5">Late</div>
              </div>
              <div className="rounded-2xl bg-indigo-50 border border-indigo-200/80 p-3 text-indigo-900">
                <div className="text-2xl font-black font-['Space_Grotesk'] text-indigo-700">{approvedAbsenceCount}</div>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-800 mt-0.5">Approved</div>
              </div>
            </div>

            {/* Session Notes Input */}
            <div className="space-y-1.5 pt-2 border-t border-slate-100">
              <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                <FileText size={13} className="text-[#6C63FF]" /> Class Session Notes
              </label>
              <textarea
                value={sessionNotes}
                onChange={(e) => setSessionNotes(e.target.value)}
                placeholder="Log lesson topic covered, lab remarks, or student instructions..."
                rows={3}
                className="w-full rounded-2xl border border-slate-200 bg-slate-50/60 p-3 text-xs text-slate-800 outline-none focus:bg-white focus:border-[#6C63FF] focus:ring-2 focus:ring-indigo-100 transition"
              />
            </div>

            {/* Future Date Alert */}
            {isFutureDate && (
              <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs font-bold text-amber-900 flex items-center gap-2">
                <AlertTriangle size={15} className="text-amber-600 shrink-0" />
                <span>Attendance cannot be logged for future dates. Please select today or an earlier date.</span>
              </div>
            )}

            {/* Primary Action Button */}
            <button
              onClick={register.save}
              disabled={!register.canSave || isFutureDate}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#6C63FF] to-[#8B5CF6] px-5 py-3.5 text-xs font-extrabold text-white shadow-lg shadow-indigo-200 transition-all hover:opacity-95 hover:scale-[1.01] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save size={15} />
              {isSaving ? "Saving Session Attendance..." : isFutureDate ? "Future Date Disabled" : "Save Attendance & Notes"}
            </button>

            {/* Secondary Action: Print Sheet */}
            <button
              onClick={() => setIsPrintModalOpen(true)}
              className="flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 transition shadow-2xs"
            >
              <Printer size={15} className="text-[#6C63FF]" />
              Print Roll Sheet / Blank Roll
            </button>

          </div>
        </div>
      </fieldset>
      </>
      )}

      {/* Printable Sheet Modal */}
      <AttendancePrintModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        programName={programs.find((p) => p.id === selectedProgram)?.name || "All Programs"}
        semesterName={selectedSemester || "Current Semester"}
        sectionName={sections.find((s) => s.id === selectedSection)?.name || "Current Section"}
        subjectName={subjects.find((s) => s.id === selectedSubject)?.name || "Current Subject"}
        periodName={selectedPeriod ? `Period ${selectedPeriod}` : "Period 1"}
        date={selectedDate}
        students={filteredStudents}
        attendance={attendance}
        notes={notes}
        sessionNotes={sessionNotes}
        trainerName="Faculty Trainer"
      />

    </div>
  )
}
