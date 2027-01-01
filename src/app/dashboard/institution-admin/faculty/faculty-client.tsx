"use client"

import { errorMessage as readErrorMessage } from "@/lib/error-message"

import { useState } from "react"
import { motion } from "framer-motion"
import { GraduationCap, Plus, Upload } from "lucide-react"
import { FacultyList } from "@/components/faculty/faculty-list"
import { CreateFacultyDialog } from "@/components/faculty/create-faculty-dialog"
import { BulkImportDialog } from "@/components/import/bulk-import-dialog"
import { useToast } from "@/components/ui/use-toast"
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog"
import { PageShell, PageHeader, SearchBar, FilterSelect, itemVariants, actionButtonClass } from "@/components/ui/page-shell"
import type { FacultyWithStats, CreateFacultyInput, UpdateFacultyInput } from "@/modules/faculty/types/faculty.types"
import { useTerms } from "@/lib/org-type-context"

interface FacultyClientPageProps {
  initialFaculty: FacultyWithStats[]
  departments: Array<{ id: string; name: string }>
  institutionId: string
}

export function FacultyClientPage({
  initialFaculty,
  departments,
  institutionId,
}: FacultyClientPageProps) {
  const t = useTerms()
  const [faculty, setFaculty] = useState<FacultyWithStats[]>(initialFaculty)
  const [search, setSearch] = useState("")
  const [deptFilter, setDeptFilter] = useState("")
  const [isOpen, setIsOpen] = useState(false)
  const [isImportOpen, setIsImportOpen] = useState(false)
  const [selectedFaculty, setSelectedFaculty] = useState<FacultyWithStats | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<FacultyWithStats | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const { toast } = useToast()

  const loadFaculty = async () => {
    setIsLoading(true)
    try {
      const response = await fetch(`/api/faculty?institution_id=${institutionId}`)
      if (!response.ok) throw new Error("Failed to load faculty")
      const data = await response.json()
      setFaculty(data)
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to load faculty",
        variant: "destructive",
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleCreateOrUpdate = async (
    data: CreateFacultyInput | UpdateFacultyInput,
    isEdit: boolean
  ) => {
    setIsLoading(true)
    try {
      const response = await fetch(
        isEdit ? `/api/faculty/${selectedFaculty?.id}` : "/api/faculty",
        {
          method: isEdit ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(isEdit ? { ...data, revision: selectedFaculty?.membership_revision } : { ...data, institution_id: institutionId }),
        }
      )
      if (!response.ok) {
        const result = await response.json().catch(() => ({}))
        throw new Error(response.status === 409 ? "STALE_STAFF_PROFILE" : result.error || (isEdit ? "Failed to update faculty" : "Failed to create faculty"))
      }
      await loadFaculty()
      setIsOpen(false)
      setSelectedFaculty(null)
      toast({
        title: "Success",
        description: isEdit ? "Faculty updated" : "Faculty member added",
      })
    } catch (error) {
      throw error
    } finally {
      setIsLoading(false)
    }
  }

  const triggerChange = (id: string, restore: boolean) => { setDeleteTarget(faculty.find((f) => f.id === id) ?? null); setRestoring(restore); setDeleteOpen(true) }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setIsLoading(true)
    try {
      const response = await fetch(`/api/faculty/${deleteTarget.id}`, { method: restoring ? "PATCH" : "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: deleteTarget.membership_revision }) })
      const resData = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(resData.error || "Failed to suspend faculty")
      await loadFaculty()
      setDeleteOpen(false)
      setDeleteTarget(null)
      toast({ title: restoring ? "Restored" : "Suspended", description: restoring ? "Profile restored. Retained teaching, advisor and timetable permissions apply when the member signs in; program oversight must be reassigned separately." : "Staff access is suspended. Teaching records remain; program oversight must be reassigned if needed." })
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to suspend faculty",
        variant: "destructive",
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleResendInvite = async (targetFaculty: FacultyWithStats) => {
    try {
      toast({ title: "Sending…", description: `Sending invite to ${targetFaculty.email}` })
      const response = await fetch("/api/invite-user", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: targetFaculty.email,
          role: targetFaculty.role || "FACULTY",
          institutionId,
        }),
      })
      const data = await response.json()
      if (!response.ok || data.error) throw new Error(data.error || "Failed to resend invite")
      toast({ title: "Invitation Sent", description: `Email sent to ${targetFaculty.email}` })
    } catch (err: unknown) {
      toast({ title: "Error", description: readErrorMessage(err) || "Failed to resend", variant: "destructive" })
    }
  }

  const filtered = faculty.filter(
    (f) =>
      (!search ||
      f.name?.toLowerCase().includes(search.toLowerCase()) ||
      f.email?.toLowerCase().includes(search.toLowerCase())) &&
      (!deptFilter || f.department_id === deptFilter)
  )

  return (
    <PageShell>
      <PageHeader
        icon={<GraduationCap className="h-5 w-5" />}
        eyebrow={`${t.faculty_member} Management`}
        title={t.faculty_plural}
        count={faculty.length}
        countLabel="Members"
        subtitle={`Track ${t.faculty_plural.toLowerCase()}, ${t.department_plural.toLowerCase()}, and teaching assignments.`}
        actions={
          <>
            <button onClick={() => setIsImportOpen(true)} className={actionButtonClass.secondary}>
              <Upload className="h-4 w-4" />
              Import CSV
            </button>
            <button onClick={() => setIsOpen(true)} className={actionButtonClass.primary}>
              <Plus className="h-4 w-4" />
              Add {t.faculty_member}
            </button>
          </>
        }
      />

      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search by name or email…"
        filters={
          <FilterSelect
            label={`All ${t.department_plural}`}
            value={deptFilter}
            onChange={setDeptFilter}
            options={departments.map(d => ({ value: d.id, label: d.name }))}
          />
        }
      />

      <motion.div variants={itemVariants}>
        <FacultyList
          faculty={filtered}
          isLoading={isLoading}
          onEdit={(f) => { setSelectedFaculty(f); setIsOpen(true) }}
          onDelete={(id) => triggerChange(id, false)}
          onRestore={(id) => triggerChange(id, true)}
          onResendInvite={handleResendInvite}
        />
      </motion.div>

      <CreateFacultyDialog
        open={isOpen}
        onOpenChange={(open) => { setIsOpen(open); if (!open) setSelectedFaculty(null) }}
        onSubmit={handleCreateOrUpdate}
        faculty={selectedFaculty}
        departments={departments}
        isLoading={isLoading}
      />

      <BulkImportDialog
        open={isImportOpen}
        onOpenChange={setIsImportOpen}
        entity="faculty"
        institutionId={institutionId}
        onImported={() => loadFaculty()}
      />

      <DeleteConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onConfirm={confirmDelete}
        title={`${restoring ? "Restore" : "Suspend"} ${deleteTarget?.name ?? t.faculty_member}?`}
        description={restoring ? "This restores the profile and retained teaching assignments, advisor duties and timetable permissions for an existing sign-in. Program Head oversight must be assigned again separately. Review duties before restoring." : "This suspends access and retains teaching records and timetable assignments. Program Head oversight assignments are revoked and must be assigned again if access is restored. Review teaching coverage separately."}
        confirmLabel={restoring ? "Restore" : "Suspend"}
        loadingLabel={restoring ? "Restoring..." : "Suspending..."}
        loading={isLoading}
      />
    </PageShell>
  )
}
