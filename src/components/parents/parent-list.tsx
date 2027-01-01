"use client"

import { motion, AnimatePresence } from "framer-motion"
import { UserCheck, UserX, Users, Mail, Phone, GraduationCap, ChevronDown, ChevronUp } from "lucide-react"
import type { Parent } from "@/modules/parents"
import { useState } from "react"
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog"
import { useToast } from "@/components/ui/use-toast"

interface ParentListProps {
  parents: Parent[]
  isLoading?: boolean
  onChangeAccess?: (parent: Parent) => void
  onRefresh?: () => void | Promise<void>
}

export function ParentList({ parents, isLoading = false, onChangeAccess, onRefresh }: ParentListProps) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [unlinkTarget, setUnlinkTarget] = useState<{ id: string; parent: string; student: string } | null>(null)
  const [unlinking, setUnlinking] = useState(false)
  const { toast } = useToast()

  const confirmUnlink = async () => {
    if (!unlinkTarget || !onRefresh) return
    setUnlinking(true)
    try {
      const response = await fetch(`/api/parents/relations?id=${encodeURIComponent(unlinkTarget.id)}`, { method: "DELETE" })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || "Could not unlink this student. Please retry.")
      }
      setUnlinkTarget(null)
      await onRefresh()
      toast({ title: "Student unlinked" })
    } catch (error) {
      toast({ title: "Could not unlink student", description: error instanceof Error ? error.message : "Please retry.", variant: "destructive" })
    } finally {
      setUnlinking(false)
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-20 rounded-2xl bg-slate-100 animate-pulse" />
        ))}
      </div>
    )
  }

  if (!parents || parents.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-200 bg-slate-50/50 py-20 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-[#6C63FF]">
          <Users className="h-7 w-7" />
        </div>
        <p className="text-base font-semibold text-slate-700">No parent accounts found</p>
        <p className="mt-1 text-sm text-slate-400 max-w-xs">
          Parent accounts are created automatically when you enroll a student with guardian details.
        </p>
      </div>
    )
  }

  return (
    <>
    <div className="overflow-hidden rounded-3xl border border-slate-100 bg-white shadow-sm">
      {/* Table header */}
      <div className="hidden md:grid grid-cols-[2fr_2fr_1fr_1fr_auto] gap-4 border-b border-slate-100 bg-slate-50/80 px-6 py-3">
        <span className="text-[10px] font-black uppercase tracking-[0.18em] text-slate-400">Parent</span>
        <span className="text-[10px] font-black uppercase tracking-[0.18em] text-slate-400">Email</span>
        <span className="text-[10px] font-black uppercase tracking-[0.18em] text-slate-400">Phone</span>
        <span className="text-[10px] font-black uppercase tracking-[0.18em] text-slate-400">Students</span>
        <span className="w-8" />
      </div>

      <AnimatePresence initial={false}>
        {parents.map((parent, idx) => {
          const students = (parent).students ?? []
          const isExpanded = expanded === parent.id
          const active = parent.is_active === true
          const initials = parent.name
            ?.split(" ")
            .map((n: string) => n[0])
            .join("")
            .toUpperCase()
            .slice(0, 2) ?? "?"

          return (
            <motion.div
              key={parent.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: idx * 0.04, duration: 0.25 }}
            >
              {/* Row */}
              <div
                className={`group flex flex-col gap-3 border-b border-slate-50 px-6 py-4 transition-colors duration-150 hover:bg-slate-50/60 md:grid md:grid-cols-[2fr_2fr_1fr_1fr_auto] md:items-center md:gap-4 ${
                  idx === parents.length - 1 ? "border-b-0" : ""
                }`}
              >
                {/* Avatar + Name */}
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 shrink-0 rounded-xl bg-indigo-100 text-[#6C63FF] flex items-center justify-center text-xs font-black">
                    {initials}
                  </div>
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 text-sm truncate">{parent.name}</p>
                    {parent.is_active !== undefined && !active && <p className="text-xs text-slate-600">Access suspended</p>}
                    <p className="text-xs text-slate-400 md:hidden truncate">{parent.email}</p>
                  </div>
                </div>

                {/* Email */}
                <div className="hidden md:flex items-center gap-2 min-w-0">
                  <Mail className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                  <span className="text-sm text-slate-600 truncate">{parent.email || "—"}</span>
                </div>

                {/* Phone */}
                <div className="hidden md:flex items-center gap-2">
                  <Phone className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                  <span className="text-sm text-slate-600">{parent.phone || "—"}</span>
                </div>

                {/* Students count */}
                <div className="flex items-center gap-2">
                  <GraduationCap className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                  <button
                    type="button"
                    aria-label={`Linked students for ${parent.name}`}
                    aria-expanded={isExpanded}
                    disabled={students.length === 0}
                    onClick={() => setExpanded(isExpanded ? null : parent.id)}
                    className="flex items-center gap-1 text-sm font-semibold text-[#6C63FF] hover:underline"
                  >
                    {students.length === 0 ? (
                      <span className="text-slate-400 font-normal">None</span>
                    ) : (
                      <>
                        {students.length}
                        {isExpanded ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                      </>
                    )}
                  </button>
                </div>

                {/* Actions */}
                <div className="flex items-center justify-end gap-1">
                  {onChangeAccess && parent.membership_revision !== undefined && (
                    <button
                      onClick={() => onChangeAccess(parent)}
                      aria-label={`${active ? "Suspend" : "Restore"} access for ${parent.name}`}
                      className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:bg-indigo-50 hover:text-indigo-700 transition-colors"
                    >
                      {active ? <UserX className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}
                    </button>
                  )}
                </div>
              </div>

              {/* Expanded students */}
              <AnimatePresence>
                {isExpanded && students.length > 0 && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2, ease: "easeInOut" }}
                    className="overflow-hidden border-b border-slate-50 bg-indigo-50/30"
                  >
                    <div className="px-6 py-4 space-y-2">
                      <p className="text-[10px] font-black uppercase tracking-[0.15em] text-slate-400 mb-3">
                        Linked Students
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {students.map((stud) => (
                          <div
                            key={stud.id}
                            className="inline-flex items-center gap-2 rounded-xl border border-indigo-100 bg-white px-3 py-1.5 shadow-sm"
                          >
                            <div className="h-6 w-6 rounded-lg bg-indigo-100 text-[#6C63FF] flex items-center justify-center text-[10px] font-black shrink-0">
                              {stud.name?.[0]?.toUpperCase() ?? "?"}
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-800 truncate">{stud.name}</p>
                              {stud.registration_number && (
                                <p className="text-[10px] text-slate-400">{stud.registration_number}</p>
                              )}
                            </div>
                            <span className="ml-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 shrink-0">
                              {stud.relationship}
                            </span>
                            {onRefresh && stud.relationId && (
                              <button type="button" onClick={() => setUnlinkTarget({ id: stud.relationId!, parent: parent.name, student: stud.name })}
                                aria-label={`Unlink ${stud.name} from ${parent.name}`}
                                className="rounded-md px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50">
                                Unlink
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          )
        })}
      </AnimatePresence>

      {/* Footer count */}
      <div className="border-t border-slate-50 bg-slate-50/50 px-6 py-3 flex items-center justify-between">
        <p className="text-xs text-slate-400 font-medium">
          Showing <span className="font-bold text-slate-600">{parents.length}</span> parent{parents.length !== 1 ? "s" : ""}
        </p>
      </div>
    </div>
    <DeleteConfirmDialog
      open={unlinkTarget !== null}
      onOpenChange={(open) => { if (!open && !unlinking) setUnlinkTarget(null) }}
      onConfirm={confirmUnlink}
      title="Unlink student?"
      description={`Remove the link between ${unlinkTarget?.parent ?? "this parent"} and ${unlinkTarget?.student ?? "this student"}? This removes the parent’s portal access to this student.`}
      confirmLabel="Unlink"
      loadingLabel="Unlinking…"
      loading={unlinking}
    />
    </>
  )
}
