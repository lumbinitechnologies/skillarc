"use client"

import type { AcademicOption, AttendanceSessionStats } from "@/lib/academic-content-types"
import { RegisterNotice, useAttendanceRegister, useCampusToday } from "@/modules/attendance/register"
import { studentAttendanceRate } from "@/modules/attendance/student-rate"
import { useState, useMemo } from "react"
import { Printer, Clock, ShieldAlert, CheckCircle, BookOpen, Save, TrendingUp, AlertCircle, Activity, ListTodo, FileText } from "lucide-react"
import AttendanceFilters from "@/modules/attendance/components/AttendanceFilters"
import AttendanceTable from "@/modules/attendance/components/AttendanceTable"
import AttendancePrintModal from "@/modules/attendance/components/AttendancePrintModal"
import { Button } from "@/components/ui/button"
import { useTerms } from "@/lib/org-type-context"

interface Props {
  clock: {zone: string | null, today: string}
  showAdvisories: boolean
  programs: AcademicOption[]
  sections: AcademicOption[]
  subjects: AcademicOption[]
  departments: AcademicOption[]
  allStats: AttendanceSessionStats[]
}

export default function AttendanceClient({
  clock,
  showAdvisories,
  programs,
  sections,
  subjects,
  departments,
  allStats,
}: Props) {
  const t = useTerms()
  
  const [activeView, setActiveView] = useState<"sheets" | "analytics">("analytics")

  // --- Sheets View States ---
  const [selectedProgram, setSelectedProgram] = useState("")
  const [selectedSemester, setSelectedSemester] = useState("")
  const [selectedSection, setSelectedSection] = useState("")
  const [selectedSubject, setSelectedSubject] = useState("")
  const [selectedPeriod, setSelectedPeriod] = useState("")
  const today = useCampusToday(clock)
  const [selectedDate, setSelectedDate] = useState(clock.today)
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false)
  const register = useAttendanceRegister(selectedSection, selectedSubject, selectedDate, Number(selectedPeriod) || null)
  const { attendance, notes, sessionNotes, studentCumulativeRates, markedBy, isSaving,
    setSessionNotes, handleStatusChange, handleNoteChange, roster: filteredStudents } = register

  // --- Analytics View States & Filters ---
  const [analDept, setAnalDept] = useState("")
  const [analProg, setAnalProg] = useState("")
  const [analSem, setAnalSem] = useState("")
  const [analSec, setAnalSec] = useState("")
  const [analSub, setAnalSub] = useState("")
  const [analPeriod, setAnalPeriod] = useState("")

  // Parse stats data in memory
  const parsedStats = useMemo(() => {
    return allStats.map(stat => {
      const section = sections.find(s => s.id === stat.section_id)
      const subject = subjects.find(sub => sub.id === stat.subject_id)
      const program = programs.find(p => p.id === section?.program_id)
      const department = departments.find(d => d.id === program?.department_id)
      
      const dateObj = new Date(stat.attendance_date + "T12:00:00")
      const month = dateObj.toLocaleDateString("en-IN", { month: "long" })
      const year = dateObj.getFullYear()
      
      // Calculate week number
      const startOfYear = new Date(year, 0, 1)
      const diff = dateObj.getTime() - startOfYear.getTime()
      const oneDay = 1000 * 60 * 60 * 24
      const dayOfYear = Math.floor(diff / oneDay)
      const week = Math.ceil((dayOfYear + startOfYear.getDay() + 1) / 7)
      
      const rate = stat.total_count > 0 
        ? studentAttendanceRate(stat.total_count - stat.absent_count, stat.total_count)
        : 0

      return {
        ...stat,
        rate,
        semester: section?.semester || subject?.semester || 1,
        program_id: program?.id,
        department_id: department?.id,
        month,
        week,
        year,
      }
    })
  }, [allStats, sections, subjects, programs, departments])

  // Filtered stats for analytics view
  const filteredStats = useMemo(() => {
    return parsedStats.filter(s => {
      if (analDept && s.department_id !== analDept) return false
      if (analProg && s.program_id !== analProg) return false
      if (analSem && String(s.semester) !== analSem) return false
      if (analSec && s.section_id !== analSec) return false
      if (analSub && s.subject_id !== analSub) return false
      if (analPeriod && String(s.period) !== analPeriod) return false
      return true
    })
  }, [parsedStats, analDept, analProg, analSem, analSec, analSub, analPeriod])

  // Key metrics calculation
  const metrics = useMemo(() => {
    const totalPresent = filteredStats.reduce((sum, s) => sum + s.present_count, 0)
    const totalLate = filteredStats.reduce((sum, s) => sum + s.late_count, 0)
    const totalAbsent = filteredStats.reduce((sum, s) => sum + s.absent_count, 0)
    const totalCount = filteredStats.reduce((sum, s) => sum + s.total_count, 0)
    
    const attendanceRate = totalCount > 0 
      ? studentAttendanceRate(totalCount-totalAbsent, totalCount)
      : 0
      
    const onTimeRate = (totalPresent + totalLate) > 0 
      ? Math.round((totalPresent / (totalPresent + totalLate)) * 100) 
      : 0

    return {
      attendanceRate,
      onTimeRate,
      totalPresent,
      totalLate,
      totalAbsent,
      totalCount,
      totalClasses: filteredStats.length
    }
  }, [filteredStats])

  // Department-Wise Averages
  const deptAverages = useMemo(() => {
    return departments.map(d => {
      const deptStats = parsedStats.filter(s => s.department_id === d.id)
      const present = deptStats.reduce((sum, s) => sum + s.present_count + s.approved_count, 0)
      const late = deptStats.reduce((sum, s) => sum + s.late_count, 0)
      const total = deptStats.reduce((sum, s) => sum + s.total_count, 0)
      const rate = total > 0 ? studentAttendanceRate(present + late, total) : 0
      return { id: d.id, name: d.name, rate, count: deptStats.length }
    }).filter(d => d.count > 0).sort((a, b) => b.rate - a.rate)
  }, [parsedStats, departments])

  // Semester-Wise Averages
  const semesterAverages = useMemo(() => {
    return [1, 2, 3, 4, 5, 6, 7, 8].map(sem => {
      const semStats = filteredStats.filter(s => s.semester === sem)
      const present = semStats.reduce((sum, s) => sum + s.present_count + s.approved_count, 0)
      const late = semStats.reduce((sum, s) => sum + s.late_count, 0)
      const total = semStats.reduce((sum, s) => sum + s.total_count, 0)
      const rate = total > 0 ? studentAttendanceRate(present + late, total) : 0
      return { semester: sem, rate, count: semStats.length }
    }).filter(s => s.count > 0)
  }, [filteredStats])

  // Monthly trends averages
  const monthlyAverages = useMemo(() => {
    const months = Array.from(new Set(filteredStats.map(s => s.month)))
    return months.map(m => {
      const mStats = filteredStats.filter(s => s.month === m)
      const present = mStats.reduce((sum, s) => sum + s.present_count + s.approved_count, 0)
      const late = mStats.reduce((sum, s) => sum + s.late_count, 0)
      const total = mStats.reduce((sum, s) => sum + s.total_count, 0)
      const rate = total > 0 ? studentAttendanceRate(present + late, total) : 0
      return { month: m, rate, count: mStats.length }
    })
  }, [filteredStats])

  // Week-of-day averages
  const weekdayAverages = useMemo(() => {
    const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    return days.map(d => {
      // Find sessions on this weekday
      const dayStats = filteredStats.filter(s => {
        const dateObj = new Date(s.attendance_date + "T12:00:00")
        const dayName = dateObj.toLocaleDateString("en-US", { weekday: "long" })
        return dayName === d
      })
      const present = dayStats.reduce((sum, s) => sum + s.present_count + s.approved_count, 0)
      const late = dayStats.reduce((sum, s) => sum + s.late_count, 0)
      const total = dayStats.reduce((sum, s) => sum + s.total_count, 0)
      const rate = total > 0 ? studentAttendanceRate(present + late, total) : 0
      return { day: d, rate, count: dayStats.length }
    }).filter(d => d.count > 0)
  }, [filteredStats])

  // Section-level averages are separate from individual staff advisories.
  const lowAttendanceSections = useMemo(() => {
    return sections.map(sec => {
      const secStats = filteredStats.filter(s => s.section_id === sec.id)
      const present = secStats.reduce((sum, s) => sum + s.present_count + s.approved_count, 0)
      const late = secStats.reduce((sum, s) => sum + s.late_count, 0)
      const total = secStats.reduce((sum, s) => sum + s.total_count, 0)
      const rate = total > 0 ? studentAttendanceRate(present + late, total) : 0
      const prog = programs.find(p => p.id === sec.program_id)
      return {
        id: sec.id,
        name: sec.name,
        semester: sec.semester,
        programName: prog?.name || "Program",
        rate,
        count: secStats.length,
      }
    }).filter(s => s.count > 0 && s.rate < 80).sort((a, b) => a.rate - b.rate)
  }, [filteredStats, sections, programs])

  const analytics = useMemo(() => {
    if (!selectedSection || !selectedSubject) return null
    const sessions = allStats.filter(s => s.subject_id === selectedSubject && s.section_id === selectedSection)
    const total = sessions.reduce((sum, s) => sum+s.total_count, 0)
    const missed = sessions.reduce((sum, s) => sum+s.absent_count, 0)
    return { totalSessions: sessions.length, averageAttendanceRate: studentAttendanceRate(total-missed, total) }
  }, [allStats, selectedSection, selectedSubject])

  const presentCount = filteredStudents.filter((s) => attendance[s.id] === "Present").length
  const absentCount = filteredStudents.filter((s) => attendance[s.id] === "Absent").length
  const lateCount = filteredStudents.filter((s) => attendance[s.id] === "Late").length
  const approvedAbsenceCount = filteredStudents.filter((s) => attendance[s.id] === "Approved Absence").length

  return (
    <div className="space-y-8 font-sans">
      
      {/* Header and Toggle view */}
      <div className="flex flex-col md:flex-row md:justify-between md:items-start gap-4 bg-white p-6 rounded-3xl border border-slate-100 shadow-sm">
        <div>
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-[#6C63FF]">Attendance Center</span>
          <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight font-['Plus_Jakarta_Sans'] mt-1">
            {activeView === "analytics" ? "Institutional Analytics" : "Attendance Sheets"}
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            {activeView === "analytics" 
              ? "Gain high-fidelity insights on class participation, filter across semesters, weeks, and departments." 
              : "Review live attendance sheets, mark daily class rosters, and print attendance records."}
          </p>
        </div>
        
        <div className="flex gap-2.5 items-center">
          {/* Active View Toggle */}
          <div className="flex bg-slate-50 p-1.5 rounded-2xl border border-slate-100 shadow-sm">
            <button
              onClick={() => setActiveView("analytics")}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all duration-200 ${
                activeView === "analytics"
                  ? "bg-white text-[#6C63FF] shadow-md shadow-indigo-100/50 border border-slate-100"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              <TrendingUp size={14} /> Analytics Hub
            </button>
            <button
              onClick={() => setActiveView("sheets")}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all duration-200 ${
                activeView === "sheets"
                  ? "bg-white text-[#6C63FF] shadow-md shadow-indigo-100/50 border border-slate-100"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              <ListTodo size={14} /> Roster Sheets
            </button>
          </div>

          {activeView === "sheets" && (
            <Button
              onClick={() => setIsPrintModalOpen(true)}
              className="rounded-2xl bg-gradient-to-r from-[var(--primary)] to-[var(--secondary)] text-white text-xs font-bold px-4 py-2.5 shadow-sm hover:opacity-95 transition"
            >
              <Printer size={16} className="mr-2" /> Print Sheet
            </Button>
          )}
        </div>
      </div>

      {/* --- ANALYTICS HUB VIEW --- */}
      {activeView === "analytics" && (
        <div className="space-y-6 animate-in fade-in duration-300">
          
          {/* Analytics Filters Toolbar */}
          <div className="bg-white border border-slate-100 rounded-3xl p-5 shadow-sm space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <Activity size={16} className="text-[#6C63FF]" />
              <h2 className="text-xs font-bold text-slate-800 uppercase tracking-wider font-['Plus_Jakarta_Sans']">Filters & Segmentations</h2>
            </div>
            
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
              <div>
                <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">{t.department}</label>
                <select
                  aria-label="Filter by department"
                  value={analDept}
                  onChange={e => {
                    setAnalDept(e.target.value)
                    setAnalProg("")
                  }}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-100 rounded-xl bg-slate-50/50 outline-none hover:border-slate-200 focus:border-[#6C63FF] transition"
                >
                  <option value="">All Departments</option>
                  {departments.map(d => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Program</label>
                <select
                  aria-label="Filter by program"
                  value={analProg}
                  onChange={e => setAnalProg(e.target.value)}
                  disabled={!analDept}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-100 rounded-xl bg-slate-50/50 outline-none hover:border-slate-200 focus:border-[#6C63FF] transition disabled:opacity-55"
                >
                  <option value="">All Programs</option>
                  {programs.filter(p => !analDept || p.department_id === analDept).map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Semester</label>
                <select
                  aria-label="Filter by semester"
                  value={analSem}
                  onChange={e => setAnalSem(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-100 rounded-xl bg-slate-50/50 outline-none hover:border-slate-200 focus:border-[#6C63FF] transition"
                >
                  <option value="">All Semesters</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map(s => (
                    <option key={s} value={String(s)}>Semester {s}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Section</label>
                <select
                  aria-label="Filter by section"
                  value={analSec}
                  onChange={e => setAnalSec(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-100 rounded-xl bg-slate-50/50 outline-none hover:border-slate-200 focus:border-[#6C63FF] transition"
                >
                  <option value="">All Sections</option>
                  {sections.filter(s => !analProg || s.program_id === analProg).map(s => (
                    <option key={s.id} value={s.id}>{s.name} (Sem {s.semester})</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Subject</label>
                <select
                  aria-label="Filter by subject"
                  value={analSub}
                  onChange={e => setAnalSub(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-100 rounded-xl bg-slate-50/50 outline-none hover:border-slate-200 focus:border-[#6C63FF] transition"
                >
                  <option value="">All Subjects</option>
                  {subjects.map(s => (
                    <option key={s.id} value={s.id}>{s.name} ({s.code})</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Period</label>
                <select
                  aria-label="Filter by period"
                  value={analPeriod}
                  onChange={e => setAnalPeriod(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-100 rounded-xl bg-slate-50/50 outline-none hover:border-slate-200 focus:border-[#6C63FF] transition"
                >
                  <option value="">All Periods</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map(p => (
                    <option key={p} value={String(p)}>Period {p}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Key Metric Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-6">
            <div className="bg-white border border-slate-100 rounded-3xl p-5 shadow-sm flex items-center justify-between">
              <div>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Average Attendance</p>
                <h3 className="text-3xl font-black text-[#6C63FF] mt-1 font-['Space_Grotesk']">{metrics.attendanceRate}%</h3>
                <p className="text-[10px] text-slate-400 mt-1">Present + Late records ratio</p>
              </div>
              <div className="w-14 h-14 rounded-2xl bg-indigo-50 flex items-center justify-center text-[#6C63FF]">
                <TrendingUp size={24} />
              </div>
            </div>

            <div className="bg-white border border-slate-100 rounded-3xl p-5 shadow-sm flex items-center justify-between">
              <div>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Total Classes Taken</p>
                <h3 className="text-3xl font-black text-[#00C2A8] mt-1 font-['Space_Grotesk']">{metrics.totalClasses}</h3>
                <p className="text-[10px] text-slate-400 mt-1">Across selected segments</p>
              </div>
              <div className="w-14 h-14 rounded-2xl bg-[#00C2A8]/10 flex items-center justify-center text-[#00C2A8]">
                <BookOpen size={24} />
              </div>
            </div>

            <div className="bg-white border border-slate-100 rounded-3xl p-5 shadow-sm flex items-center justify-between">
              <div>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">On-Time Arrival</p>
                <h3 className="text-3xl font-black text-[#8B5CF6] mt-1 font-['Space_Grotesk']">{metrics.onTimeRate}%</h3>
                <p className="text-[10px] text-slate-400 mt-1">Present vs Late arrivals</p>
              </div>
              <div className="w-14 h-14 rounded-2xl bg-purple-50 flex items-center justify-center text-[#8B5CF6]">
                <Clock size={24} />
              </div>
            </div>

            {showAdvisories && <div className="bg-white border border-slate-100 rounded-3xl p-5 shadow-sm flex items-center justify-between">
              <div>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">At-Risk Sections</p>
                <h3 className="text-3xl font-black text-[#FFB020] mt-1 font-['Space_Grotesk']">{lowAttendanceSections.length}</h3>
                <p className="text-[10px] text-slate-400 mt-1">Sections below 80% attendance</p>
              </div>
              <div className="w-14 h-14 rounded-2xl bg-[#FFB020]/10 flex items-center justify-center text-[#FFB020]">
                <ShieldAlert size={24} />
              </div>
            </div>}
          </div>

          {/* Graphed Segment Comparison */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            
            {/* Department Wise Attendance Rate (Horizontal premium bar chart) */}
            <div className="bg-white border border-slate-100 rounded-3xl p-6 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider font-['Plus_Jakarta_Sans']">{t.department} Performance</h3>
                <span className="text-[10px] font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded">All-Time</span>
              </div>
              
              <div className="space-y-4 pt-2">
                {deptAverages.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-10">No department stats available.</p>
                ) : (
                  deptAverages.map(d => (
                    <div key={d.id} className="space-y-1.5">
                      <div className="flex justify-between text-xs font-bold text-slate-700">
                        <span>{d.name}</span>
                        <span>{d.rate}%</span>
                      </div>
                      <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
                        <div 
                          className="bg-gradient-to-r from-[var(--primary)] to-[var(--secondary)] h-full rounded-full transition-all duration-500"
                          style={{ width: `${d.rate}%` }}
                        />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Semester-Wise performance (Vertical visual bars) */}
            <div className="bg-white border border-slate-100 rounded-3xl p-6 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider font-['Plus_Jakarta_Sans']">Semester Breakdown</h3>
                <span className="text-[10px] font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded">S1 - S8</span>
              </div>

              {semesterAverages.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-10">No semester stats available.</p>
              ) : (
                <div className="flex items-end justify-between gap-3 h-48 pt-4">
                  {semesterAverages.map(s => (
                    <div key={s.semester} className="flex-1 flex flex-col items-center gap-2 group cursor-pointer">
                      <div className="relative w-full flex justify-center">
                        <span className="absolute -top-6 bg-slate-800 text-white text-[9px] font-bold px-1.5 py-0.5 rounded opacity-0 group-hover:opacity-100 transition duration-200 shadow-sm">{s.rate}%</span>
                        <div 
                          className="w-7 rounded-t-lg bg-gradient-to-b from-[var(--primary)] to-[var(--primary-400)] hover:from-[var(--primary-600)] transition-all duration-500 shadow-sm shadow-indigo-100"
                          style={{ height: `${(s.rate / 100) * 120}px` }}
                        />
                      </div>
                      <span className="text-[10px] font-bold text-slate-500">Sem {s.semester}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            
            {/* Monthly Trend List */}
            <div className="bg-white border border-slate-100 rounded-3xl p-6 shadow-sm space-y-4 col-span-1">
              <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider font-['Plus_Jakarta_Sans']">Monthly Trends</h3>
              <div className="space-y-3 pt-2">
                {monthlyAverages.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-10">No monthly trends logged.</p>
                ) : (
                  monthlyAverages.map((m, i) => (
                    <div key={i} className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 border border-slate-100/50 hover:bg-slate-100/50 transition">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-xl bg-indigo-50 text-[#6C63FF] flex items-center justify-center font-bold text-xs">
                          {m.month.substring(0, 3)}
                        </div>
                        <span className="text-xs font-bold text-slate-700">{m.month}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-extrabold text-[#6C63FF] font-['Space_Grotesk']">{m.rate}%</span>
                        <span className="text-[10px] text-slate-400 font-semibold">{m.count} classes</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Weekly Attendance Trend (weekday averages) */}
            <div className="bg-white border border-slate-100 rounded-3xl p-6 shadow-sm space-y-4 col-span-1">
              <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider font-['Plus_Jakarta_Sans']">Day-of-Week Trends</h3>
              <div className="space-y-3 pt-2">
                {weekdayAverages.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-10">No day-of-week trends logged.</p>
                ) : (
                  weekdayAverages.map((w, i) => (
                    <div key={i} className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 border border-slate-100/50 hover:bg-slate-100/50 transition">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-xl bg-purple-50 text-[#8B5CF6] flex items-center justify-center font-bold text-[10px]">
                          {w.day.substring(0, 3)}
                        </div>
                        <span className="text-xs font-bold text-slate-700">{w.day}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-extrabold text-[#8B5CF6] font-['Space_Grotesk']">{w.rate}%</span>
                        <span className="text-[10px] text-slate-400 font-semibold">{w.count} classes</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {showAdvisories && (
            <div className="bg-white border border-slate-100 rounded-3xl p-6 shadow-sm space-y-4 col-span-1">
              <div className="flex items-center gap-2 text-rose-600">
                <AlertCircle size={16} />
                <h3 className="text-sm font-bold uppercase tracking-wider font-['Plus_Jakarta_Sans']">Roster Risk Alert</h3>
              </div>
              <p className="text-[11px] text-slate-400 font-medium">Review sections below the 80% staff advisory threshold.</p>
              
              <div className="space-y-3 pt-2 max-h-60 overflow-y-auto">
                {lowAttendanceSections.length === 0 ? (
                  <div className="text-center py-10 bg-emerald-50/20 border border-emerald-100/50 rounded-2xl p-4 flex flex-col items-center gap-1">
                    <CheckCircle className="text-emerald-500 w-6 h-6" />
                    <p className="text-xs font-bold text-slate-700">All Sections Stable</p>
                    <p className="text-[10px] text-slate-400">No sections below 80% for these filters.</p>
                  </div>
                ) : (
                  lowAttendanceSections.map(s => (
                    <div key={s.id} className="flex items-center justify-between p-3 rounded-2xl bg-rose-50/50 border border-rose-100/50">
                      <div>
                        <p className="text-xs font-extrabold text-slate-800">{s.programName} · Section {s.name}</p>
                        <p className="text-[10px] text-slate-400 font-semibold mt-0.5">Semester {s.semester}</p>
                      </div>
                      <div className="text-right">
                        <span className="text-xs font-black text-rose-600 font-['Space_Grotesk']">{s.rate}%</span>
                        <p className="text-[9px] text-rose-500 font-bold mt-0.5">Review</p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
            )}
          </div>

        </div>
      )}

      {/* --- ATTENDANCE ROSTER SHEET VIEW (ORIGINAL VIEW) --- */}
      {activeView === "sheets" && (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start animate-in fade-in duration-300">
          {/* Left Panel */}
          <div className="col-span-1 md:col-span-3">
            <AttendanceFilters
              programs={programs}
              sections={sections}
              subjects={subjects}
              selectedProgram={selectedProgram}
              selectedSemester={selectedSemester}
              selectedSection={selectedSection}
              selectedSubject={selectedSubject}
              selectedPeriod={selectedPeriod}
              selectedDate={selectedDate}
              setSelectedProgram={setSelectedProgram}
              setSelectedSemester={setSelectedSemester}
              setSelectedSection={setSelectedSection}
              setSelectedSubject={setSelectedSubject}
              maxDate={today}
              setSelectedPeriod={setSelectedPeriod}
              setSelectedDate={setSelectedDate}
            />
          </div>

          {/* Center - Students List */}
          <div className="col-span-1 md:col-span-6 space-y-4">
            <RegisterNotice register={register} />
            <fieldset disabled={!register.enabled || selectedDate > today} className="min-w-0" aria-label="Attendance records">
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

            {/* Action Row */}
            {selectedSubject && selectedSection && selectedPeriod && selectedDate && (
              <div className="flex justify-end pt-2">
                <Button
                  onClick={register.save}
                  disabled={!register.canSave || selectedDate > today}
                  className="rounded-2xl bg-[#6C63FF] hover:bg-[#5b52e0] text-white font-bold text-xs px-6 py-3 shadow-md transition-all flex items-center gap-2"
                >
                  <Save size={16} />
                  {isSaving ? "Saving..." : "Save Attendance & Notes"}
                </Button>
              </div>
            )}
            </fieldset>
          </div>

          {/* Right Panel - Session Summary & Analytics */}
          <div className="col-span-1 md:col-span-3 space-y-6">
            {/* Faculty Status Card */}
            <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
              <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider font-['Plus_Jakarta_Sans']">
                Session Status
              </h2>
              
              {markedBy ? (
                <div className="p-4 bg-emerald-50/50 border border-emerald-100 rounded-2xl flex items-center gap-3">
                  <CheckCircle className="text-emerald-500 shrink-0" size={18} />
                  <div>
                    <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Recorded By</p>
                    <p className="text-xs font-bold text-slate-800">{markedBy}</p>
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl flex items-center gap-3">
                  <ShieldAlert className="text-slate-400 shrink-0" size={18} />
                  <div>
                    <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Status</p>
                    <p className="text-xs font-bold text-slate-600">No attendance marked yet</p>
                  </div>
                </div>
              )}

              <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl space-y-3 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Total Enrolled</span>
                  <span className="font-bold text-slate-900 font-['Space_Grotesk']">{filteredStudents.length}</span>
                </div>
                <div className="flex justify-between text-emerald-600 font-medium">
                  <span>Present</span>
                  <span className="font-bold font-['Space_Grotesk']">{presentCount}</span>
                </div>
                <div className="flex justify-between text-rose-600 font-medium">
                  <span>Absent</span>
                  <span className="font-bold font-['Space_Grotesk']">{absentCount}</span>
                </div>
                <div className="flex justify-between text-amber-600 font-medium">
                  <span>Late</span>
                  <span className="font-bold font-['Space_Grotesk']">{lateCount}</span>
                </div>
                <div className="flex justify-between text-blue-600 font-medium">
                  <span>Approved Absence</span>
                  <span className="font-bold font-['Space_Grotesk']">{approvedAbsenceCount}</span>
                </div>
              </div>
            </div>

            {/* Session Notes Card */}
            <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#6C63FF]" />
                <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider font-['Plus_Jakarta_Sans']">
                  Class Session Notes
                </h2>
              </div>
              <textarea
                aria-label="Class session notes" maxLength={4000} disabled={!register.enabled || selectedDate > today}
                value={sessionNotes}
                onChange={(e) => setSessionNotes(e.target.value)}
                placeholder="Log overall class notes, lab instructions, or special circumstances for this period..."
                rows={3}
                className="w-full rounded-2xl border border-slate-200 p-3 text-xs text-slate-800 outline-none focus:border-[#6C63FF] focus:ring-2 focus:ring-indigo-100 transition"
              />
            </div>

            {/* Subject Analytics Card */}
            {analytics && (
              <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
                <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider font-['Plus_Jakarta_Sans']">
                  Subject Analytics
                </h2>
                
                <div className="space-y-4">
                  <div className="p-4 bg-indigo-50/50 border border-indigo-100/50 rounded-2xl space-y-1">
                    <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Total Classes Taken</p>
                    <p className="text-2xl font-bold text-[#6C63FF] font-['Space_Grotesk']">{analytics.totalSessions}</p>
                  </div>

                  <div className="p-4 bg-teal-50/30 border border-teal-100/50 rounded-2xl space-y-2">
                    <div className="flex justify-between items-baseline">
                      <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Average Attendance</p>
                      <p className="text-xl font-bold text-[#00C2A8] font-['Space_Grotesk']">{analytics.averageAttendanceRate}%</p>
                    </div>
                    
                    {/* Progress Bar */}
                    <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                      <div 
                        className="bg-[#00C2A8] h-full transition-all duration-500" 
                        style={{ width: `${analytics.averageAttendanceRate}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Printable Sheet Modal */}
      <AttendancePrintModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        programName={programs.find(p => p.id === selectedProgram)?.name || "All Programs"}
        semesterName={selectedSemester || "Current Semester"}
        sectionName={sections.find(s => s.id === selectedSection)?.name || "Current Section"}
        subjectName={subjects.find(s => s.id === selectedSubject)?.name || "Current Subject"}
        periodName={selectedPeriod ? `Period ${selectedPeriod}` : "Period 1"}
        date={selectedDate}
        students={filteredStudents}
        attendance={attendance}
        notes={notes}
        sessionNotes={sessionNotes}
        trainerName={markedBy || "Institution Admin"}
      />

    </div>
  )
}
