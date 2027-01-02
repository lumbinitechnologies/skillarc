"use client"

import { useCurrentTime } from "@/hooks/use-current-time"


import { useState, useEffect, useMemo } from "react"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { useToast } from "@/components/ui/use-toast"
import { motion, AnimatePresence } from "framer-motion"
import {
  X,
  GraduationCap,
  User,
  Phone,
  BookOpen,
  KeyRound,
  ChevronDown,
  Check,
  ArrowRight,
  ArrowLeft,
  Mail,
  Users,
  Calendar,
} from "lucide-react"
import type { StudentWithSection, CreateStudentInput, UpdateStudentInput } from "@/modules/students"
import { useTerms, useIsSchool } from "@/lib/org-type-context"

interface CreateStudentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (data: CreateStudentInput | UpdateStudentInput, isEdit: boolean) => Promise<void>
  student?: StudentWithSection | null
  sections: Array<{ id: string; name: string; semester: number; program_id: string }>
  programs: Array<{ id: string; name: string }>
  isLoading?: boolean
}

const slideVariants = {
  enter: (direction: number) => ({
    x: direction > 0 ? 160 : -160,
    opacity: 0,
    filter: "blur(4px)",
  }),
  center: {
    x: 0,
    opacity: 1,
    filter: "blur(0px)",
    transition: {
      x: { type: "spring" as const, stiffness: 260, damping: 25 },
      opacity: { duration: 0.15 },
    },
  },
  exit: (direction: number) => ({
    x: direction < 0 ? 160 : -160,
    opacity: 0,
    filter: "blur(4px)",
    transition: {
      x: { type: "spring" as const, stiffness: 260, damping: 25 },
      opacity: { duration: 0.15 },
    },
  }),
}

export function CreateStudentDialog({
  open,
  onOpenChange,
  onSubmit,
  student,
  sections,
  programs,
  isLoading = false,
}: CreateStudentDialogProps) {
  const currentTime = useCurrentTime()
  const currentYear = currentTime ? new Date(currentTime).getFullYear() : 0
  const admissionYearOptions = useMemo(
    () => Array.from({ length: 6 }, (_, i) => currentYear - i),
    [currentYear]
  )

  const emptyForm = {
    name: "", email: "",
    section_id: "", semester: 1, program_id: null as string | null,
    institution_id: "", phone: "", registration_number: "",
    admission_year: currentYear,
    dob: "",
    gender: "",
    parentName: "", parentEmail: "", parentPhone: "", parentRelationship: "Guardian"
  }

  const fromStudent = () => ({
    ...emptyForm,
    name: student?.name || "",
    email: student?.email || "",
    section_id: student?.section_id || "",
    semester: student?.semester || 1,
    program_id: student?.program_id || null,
    institution_id: student?.institution_id || "",
    phone: student?.phone || "",
    registration_number: student?.registration_number || "",
    admission_year: student?.admission_year || currentYear,
    dob: student?.dob ? String(student.dob).slice(0, 10) : "",
    gender: student?.gender || "",
  })

  const [step, setStep] = useState(1)
  const [direction, setDirection] = useState(0)
  const [formData, setFormData] = useState<CreateStudentInput | UpdateStudentInput>(fromStudent())
  const { toast } = useToast()
  const t = useTerms()
  const isSchool = useIsSchool()

  // Reset steps and form state when modal toggles
  const [previousSource0, setPreviousSource0] = useState<readonly unknown[] | null>(null)
  const nextSource0 = [open, student]
  if (previousSource0 === null || nextSource0.some((value, index) => !Object.is(value, previousSource0[index]))) {
    setPreviousSource0(nextSource0)
    ;(() => {
    if (open) {
      setStep(1)
      setDirection(0)
      setFormData(fromStudent())
    }
  })()
  }

  useEffect(() => {
    async function fetchGuardian() {
      if (student?.id) {
        try {
          const res = await fetch(`/api/parents/relations?student_id=${student.id}`)
          if (res.ok) {
            const rels = await res.json()
            if (rels && rels.length > 0) {
              const rel = rels[0]
              setFormData(prev => ({
                ...prev,
                parentName: rel.parent?.name || "",
                parentEmail: rel.parent?.email || "",
                parentPhone: rel.parent?.phone || "",
                parentRelationship: rel.relationship || "Guardian"
              }))
            }
          }
        } catch (err) {
          console.error("Failed to load guardian details:", err)
        }
      }
    }
    fetchGuardian()
  }, [student])

  const availableSemesters = useMemo(() => [
    ...new Set(
      sections
        .filter(s => s.program_id === formData.program_id)
        .map(s => s.semester)
    ),
  ].sort((a, b) => a - b), [sections, formData.program_id])

  const filteredSections = useMemo(() =>
    sections.filter(s =>
      s.program_id === formData.program_id &&
      s.semester === formData.semester
    ), [sections, formData.program_id, formData.semester])

  // Automatically sync semester state if it's invalid for the selected program
  const [resetInputs0, setResetInputs0] = useState<readonly unknown[] | null>(null)
  const nextResetInputs0 = [availableSemesters, formData.semester]
  if (resetInputs0 === null || nextResetInputs0.some((value, index) => !Object.is(value, resetInputs0[index]))) {
    setResetInputs0(nextResetInputs0)

    if (availableSemesters.length > 0 && (!formData.semester || !availableSemesters.includes(formData.semester))) {
      setFormData(prev => ({ ...prev, semester: availableSemesters[0], section_id: "" }))
    }

  }

  function set<K extends keyof typeof formData>(key: K, value: (typeof formData)[K]) {
    setFormData(prev => ({ ...prev, [key]: value }))
  }

  function handleProgramChange(program_id: string) {
    setFormData(prev => ({ ...prev, program_id, section_id: "", semester: 1 }))
  }

  function handleSemesterChange(v: string) {
    setFormData(prev => ({ ...prev, semester: parseInt(v), section_id: "" }))
  }

  const handleNextStep = () => {
    if (step === 1) {
      if (!(formData.name || "").trim()) {
        toast({ title: "Validation Error", description: "Full Name is required.", variant: "destructive" })
        return
      }
      if (!student && !((formData).email || "").trim()) {
        toast({ title: "Validation Error", description: "Email address is required.", variant: "destructive" })
        return
      }
      setDirection(1)
      setStep(2)
    } else if (step === 2) {
      if (!student && !formData.program_id) {
        toast({ title: "Validation Error", description: `Please select a ${t.program}.`, variant: "destructive" })
        return
      }
      if (!student && !isSchool && !formData.semester) {
        toast({ title: "Validation Error", description: `Please select a ${t.semester}.`, variant: "destructive" })
        return
      }
      if (!student && !formData.section_id) {
        toast({ title: "Validation Error", description: `Please select a ${t.section}.`, variant: "destructive" })
        return
      }
      setDirection(1)
      setStep(3)
    }
  }

  const handlePrevStep = () => {
    setDirection(-1)
    setStep(prev => Math.max(1, prev - 1))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!formData.name || (!student && (!formData.email || !formData.section_id))) {
      toast({ title: "Missing fields", description: "Name, email, and section are required", variant: "destructive" })
      return
    }
    try {
      if (student) {
        const profile: UpdateStudentInput = { ...formData }
        delete profile.program_id
        delete profile.section_id
        delete profile.semester
        await onSubmit(profile, true)
      } else {
        await onSubmit(formData, false)
      }
      onOpenChange(false)
    } catch (error) {
      toast({ title: "Error", description: error instanceof Error ? error.message : "Something went wrong", variant: "destructive" })
    }
  }

  const isEdit = !!student

  const stepsList = [
    { label: "Identity", icon: User },
    { label: "Academics", icon: BookOpen },
    { label: "Guardian", icon: Users }
  ]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-0 overflow-hidden bg-white/95 backdrop-blur-xl border border-slate-200/80 shadow-2xl rounded-[28px] sm:max-w-[540px] w-[95%] font-['Plus_Jakarta_Sans',sans-serif]">
        
        {/* Glow Spheres */}
        <div className="absolute -top-12 -left-12 w-48 h-48 rounded-full bg-gradient-to-tr from-slate-100 to-slate-200/50 blur-3xl pointer-events-none" />
        <div className="absolute -bottom-16 -right-16 w-52 h-52 rounded-full bg-gradient-to-tr from-slate-100 to-slate-200/30 blur-3xl pointer-events-none" />

        {/* Header (Clean, Editorial white layout) */}
        <div className="bg-white px-6 py-5 flex items-center justify-between border-b border-slate-100 relative z-10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-slate-50 flex items-center justify-center border border-slate-200/60 shadow-sm text-slate-800">
              <GraduationCap size={20} />
            </div>
            <div>
              <h2 className="text-lg font-black text-slate-900 tracking-tight leading-none">
                {isEdit ? "Edit Student Profile" : "Register Student"}
              </h2>
              <p className="text-xs text-slate-400 mt-1 font-medium">
                {isEdit ? "Modify student catalog parameters" : "Configure new student catalog metadata"}
              </p>
            </div>
          </div>
          <button
            onClick={() => onOpenChange(false)}
            className="w-8 h-8 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200/50 flex items-center justify-center cursor-pointer transition-all duration-200"
          >
            <X size={15} className="text-slate-500" />
          </button>
        </div>

        {/* Step Progress Line */}
        <div className="relative flex items-center justify-between px-10 py-5 border-b border-slate-100 bg-slate-50/10">
          <div className="absolute left-[52px] right-[52px] top-1/2 h-[2px] bg-slate-100 -translate-y-1/2 z-0" />
          <div
            className="absolute left-[52px] top-1/2 h-[2px] bg-slate-900 -translate-y-1/2 transition-all duration-300 z-0"
            style={{ width: `${(step - 1) * 50}%` }}
          />
          {stepsList.map((s, idx) => {
            const StepIcon = s.icon
            const isCompleted = step > idx + 1
            const isActive = step === idx + 1
            return (
              <div key={idx} className="relative z-10 flex flex-col items-center gap-1.5">
                <div className={`h-9 w-9 rounded-2xl flex items-center justify-center transition-all duration-300 border ${
                  isCompleted || isActive
                    ? "bg-slate-900 border-slate-900 text-white shadow-lg shadow-slate-200"
                    : "bg-white border-slate-200 text-slate-400"
                }`}>
                  {isCompleted ? <Check className="h-4 w-4" /> : <StepIcon className="h-4 w-4" />}
                </div>
                <span className={`text-[10px] font-black uppercase tracking-[0.15em] transition-all ${
                  isActive || isCompleted ? "text-slate-900" : "text-slate-400"
                }`}>
                  {s.label}
                </span>
              </div>
            )
          })}
        </div>

        {/* Sliding Body */}
        <div className="overflow-hidden">
          <AnimatePresence mode="wait" custom={direction}>
            <motion.div
              key={step}
              custom={direction}
              variants={slideVariants}
              initial="enter"
              animate="center"
              exit="exit"
              className="px-6 py-5 flex flex-col gap-4 max-h-[52vh] overflow-y-auto"
            >
              {step === 1 && (
                <>
                  {/* Name */}
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Full Name <span className="text-red-500">*</span></label>
                    <Input
                      placeholder="e.g. Arjun Reddy"
                      value={formData.name}
                      onChange={e => set("name", e.target.value)}
                      className="h-12 px-4 rounded-2xl border border-slate-200/80 bg-white/50 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md transition-all duration-300 text-slate-800 placeholder-slate-400 text-sm font-medium outline-none"
                    />
                  </div>

                  {/* Email — create only */}
                  {!isEdit && (
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Email Address <span className="text-red-500">*</span></label>
                      <div className="relative">
                        <Input
                          type="email"
                          placeholder="student@college.edu"
                          value={(formData).email || ""}
                          onChange={e => set("email", e.target.value)}
                          className="h-12 pl-11 pr-4 rounded-2xl border border-slate-200/80 bg-white/50 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md transition-all duration-300 text-slate-800 placeholder-slate-400 text-sm font-medium outline-none"
                        />
                        <Mail size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                      </div>
                    </div>
                  )}

                  {/* Phone */}
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Phone Number</label>
                    <div className="relative">
                      <Input
                        type="tel"
                        placeholder="e.g. 9876543210"
                        value={(formData).phone || ""}
                        onChange={e => set("phone", e.target.value)}
                        className="h-12 pl-11 pr-4 rounded-2xl border border-slate-200/80 bg-white/50 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md transition-all duration-300 text-slate-800 placeholder-slate-400 text-sm font-medium outline-none"
                      />
                      <Phone size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                    </div>
                  </div>

                  {/* Gender & DOB */}
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Gender</label>
                      <div className="relative">
                        <select
                          value={(formData).gender || ""}
                          onChange={e => set("gender", e.target.value)}
                          className="w-full h-12 pl-4 pr-10 rounded-2xl border border-slate-200/80 bg-white/50 text-sm font-medium text-slate-800 outline-none appearance-none transition-all duration-300 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md cursor-pointer"
                        >
                          <option value="">Select Gender</option>
                          <option value="Male">Male</option>
                          <option value="Female">Female</option>
                          <option value="Other">Other</option>
                        </select>
                        <ChevronDown size={14} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Date of Birth</label>
                      <div className="relative">
                        <Input
                          type="date"
                          value={(formData).dob || ""}
                          onChange={e => set("dob", e.target.value)}
                          className="h-12 pl-11 pr-4 rounded-2xl border border-slate-200/80 bg-white/50 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md transition-all duration-300 text-slate-800 placeholder-slate-400 text-sm font-medium outline-none"
                        />
                        <Calendar size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                      </div>
                    </div>
                  </div>

                  {/* Reg No & Admission Year */}
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Reg. Number</label>
                      <Input
                        placeholder="e.g. 22CSE001"
                        value={(formData).registration_number || ""}
                        onChange={e => set("registration_number", e.target.value)}
                        className="h-12 px-4 rounded-2xl border border-slate-200/80 bg-white/50 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md transition-all duration-300 text-slate-800 placeholder-slate-400 text-sm font-medium outline-none"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Admission Year</label>
                      <div className="relative">
                        <select
                          value={(formData).admission_year || currentYear}
                          onChange={e => set("admission_year", parseInt(e.target.value))}
                          className="w-full h-12 pl-4 pr-10 rounded-2xl border border-slate-200/80 bg-white/50 text-sm font-medium text-slate-800 outline-none appearance-none transition-all duration-300 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md cursor-pointer"
                        >
                          {admissionYearOptions.map(y => (
                            <option key={y} value={y}>{y}</option>
                          ))}
                        </select>
                        <ChevronDown size={14} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {step === 2 && isEdit && (
                <p className="rounded-xl bg-slate-50 p-4 text-sm">
                  Use Manage enrolment in the student list to transfer or withdraw a student.
                  Saving this profile keeps the current placement.
                </p>
              )}

              {step === 2 && !isEdit && (
                <>
                  {/* Program */}
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">{t.program} <span className="text-red-500">*</span></label>
                    <div className="relative">
                      <select
                        value={formData.program_id || ""}
                        onChange={e => handleProgramChange(e.target.value)}
                        className="w-full h-12 pl-4 pr-10 rounded-2xl border border-slate-200/80 bg-white/50 text-sm font-medium text-slate-800 outline-none appearance-none transition-all duration-300 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md cursor-pointer"
                      >
                        <option value="">Select program...</option>
                        {programs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                      <ChevronDown size={14} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    </div>
                  </div>

                  {/* Semester & Section */}
                  <div className={`grid gap-4 ${isSchool ? "grid-cols-1" : "grid-cols-2"}`}>
                    {!isSchool && (
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">{t.semester} <span className="text-red-500">*</span></label>
                      <div className="relative">
                        <select
                          value={formData.semester || ""}
                          onChange={e => handleSemesterChange(e.target.value)}
                          disabled={!formData.program_id}
                          className="w-full h-12 pl-4 pr-10 rounded-2xl border border-slate-200/80 bg-white/50 text-sm font-medium text-slate-800 outline-none appearance-none transition-all duration-300 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md cursor-pointer disabled:bg-slate-50 disabled:text-slate-400 disabled:cursor-not-allowed"
                        >
                          {!formData.program_id ? (
                            <option value="">Select {t.program.toLowerCase()} first</option>
                          ) : availableSemesters.length === 0 ? (
                            <option value="">No {t.semester_plural}</option>
                          ) : (
                            availableSemesters.map(s => <option key={s} value={s}>{t.semester} {s}</option>)
                          )}
                        </select>
                        <ChevronDown size={14} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                      </div>
                    </div>
                    )}

                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">{t.section} <span className="text-red-500">*</span></label>
                      <div className="relative">
                        <select
                          value={formData.section_id || ""}
                          onChange={e => set("section_id", e.target.value)}
                          disabled={!formData.program_id}
                          className="w-full h-12 pl-4 pr-10 rounded-2xl border border-slate-200/80 bg-white/50 text-sm font-medium text-slate-800 outline-none appearance-none transition-all duration-300 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md cursor-pointer disabled:bg-slate-50 disabled:text-slate-400 disabled:cursor-not-allowed"
                        >
                          <option value="">
                            {!formData.program_id
                              ? `Select ${t.program.toLowerCase()} first`
                              : filteredSections.length === 0
                                ? `No ${t.section_plural} available`
                                : `Select ${t.section.toLowerCase()}`}
                          </option>
                          {filteredSections.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                        <ChevronDown size={14} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {step === 3 && (
                <>
                  {/* Section header */}
                  <div className="flex items-center gap-2 pb-1">
                    <Users size={15} className="text-slate-400" />
                    <p className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">
                      Parent / Guardian Details
                      <span className="ml-1.5 font-medium normal-case tracking-normal text-slate-300">(optional)</span>
                    </p>
                  </div>

                  {/* Parent Name & Email */}
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Full Name</label>
                      <Input
                        placeholder="e.g. Ramesh Kumar"
                        value={(formData).parentName || ""}
                        onChange={e => set("parentName", e.target.value)}
                        className="h-12 px-4 rounded-2xl border border-slate-200/80 bg-white/50 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md transition-all duration-300 text-slate-800 placeholder-slate-400 text-sm font-medium outline-none"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Email Address</label>
                      <div className="relative">
                        <Input
                          type="email"
                          placeholder="parent@example.com"
                          value={(formData).parentEmail || ""}
                          onChange={e => set("parentEmail", e.target.value)}
                          className="h-12 pl-11 pr-4 rounded-2xl border border-slate-200/80 bg-white/50 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md transition-all duration-300 text-slate-800 placeholder-slate-400 text-sm font-medium outline-none"
                        />
                        <Mail size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                      </div>
                    </div>
                  </div>

                  {/* Parent Phone & Relationship */}
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Phone Number</label>
                      <div className="relative">
                        <Input
                          type="tel"
                          placeholder="e.g. 9876543210"
                          value={(formData).parentPhone || ""}
                          onChange={e => set("parentPhone", e.target.value)}
                          className="h-12 pl-11 pr-4 rounded-2xl border border-slate-200/80 bg-white/50 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md transition-all duration-300 text-slate-800 placeholder-slate-400 text-sm font-medium outline-none"
                        />
                        <Phone size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-slate-400">Relationship</label>
                      <div className="relative">
                        <select
                          value={(formData).parentRelationship || "Guardian"}
                          onChange={e => set("parentRelationship", e.target.value)}
                          className="w-full h-12 pl-4 pr-10 rounded-2xl border border-slate-200/80 bg-white/50 text-sm font-medium text-slate-800 outline-none appearance-none transition-all duration-300 focus:border-slate-900 focus:ring-2 focus:ring-slate-100 hover:border-slate-300 hover:shadow-md cursor-pointer"
                        >
                          <option value="Father">Father</option>
                          <option value="Mother">Mother</option>
                          <option value="Guardian">Guardian</option>
                          <option value="Other">Other</option>
                        </select>
                        <ChevronDown size={14} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                      </div>
                    </div>
                  </div>

                  {/* Info note */}
                  <motion.div
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="flex gap-3 items-start p-3.5 rounded-2xl bg-slate-50 border border-slate-200 mt-2"
                  >
                    <div className="w-7 h-7 rounded-xl flex-shrink-0 bg-white flex items-center justify-center border border-slate-200 shadow-sm text-slate-700">
                      <KeyRound size={13} />
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed font-semibold">
                      {isEdit
                        ? "If a parent email is provided, the parent account will be created and linked to this student automatically."
                        : "The student will receive an invitation email. If parent details are provided, a parent account will also be created and linked automatically."}
                    </p>
                  </motion.div>
                </>
              )}
            </motion.div>
          </AnimatePresence>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-100 flex gap-3 bg-slate-50/30 z-10 relative">
          {step > 1 ? (
            <Button
              type="button"
              variant="outline"
              onClick={handlePrevStep}
              className="flex-1 h-11 text-xs font-bold text-slate-600 rounded-2xl bg-white border border-slate-200/80 hover:bg-slate-50 transition-all hover:scale-[1.02] active:scale-[0.98] duration-200 flex items-center justify-center gap-1.5 outline-none"
            >
              <ArrowLeft size={14} />
              Back
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="flex-1 h-11 text-xs font-bold text-slate-600 rounded-2xl bg-white border border-slate-200/80 hover:bg-slate-50 transition-all hover:scale-[1.02] active:scale-[0.98] duration-200 outline-none"
            >
              Cancel
            </Button>
          )}

          {step < 3 ? (
            <Button
              type="button"
              onClick={handleNextStep}
              className="flex-[2] h-11 text-xs font-bold text-white rounded-2xl bg-slate-900 hover:bg-slate-800 transition-all hover:scale-[1.02] active:scale-[0.98] duration-200 flex items-center justify-center gap-1.5 shadow-md shadow-slate-200 border-none outline-none"
            >
              Continue
              <ArrowRight size={14} />
            </Button>
          ) : (
            <Button
              type="submit"
              onClick={handleSubmit}
              disabled={isLoading}
              className="flex-[2] h-11 text-xs font-bold text-white rounded-2xl bg-slate-900 hover:bg-slate-800 transition-all hover:scale-[1.02] active:scale-[0.98] duration-200 flex items-center justify-center gap-1.5 shadow-md shadow-slate-200 border-none outline-none disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? "Saving..." : isEdit ? "Save Changes" : "Register Student"}
            </Button>
          )}
        </div>

      </DialogContent>
    </Dialog>
  )
}
