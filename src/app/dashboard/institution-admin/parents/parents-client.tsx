"use client"

import { useState, useCallback } from "react"
import { Users } from "lucide-react"
import { ParentList } from "@/components/parents/parent-list"
import { BulkImportDialog } from "@/components/import/bulk-import-dialog"
import { useToast } from "@/components/ui/use-toast"
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog"
import { PageShell, PageHeader, SearchBar, FilterSelect, itemVariants } from "@/components/ui/page-shell"
import { motion } from "framer-motion"
import { updateParentAccess, type Parent } from "@/modules/parents"

type RegistryParent = Parent & { _departmentIds?: string[]; _programIds?: string[]; _sectionIds?: string[]; _childCount?: number }

interface ParentsClientPageProps {
  initialParents: RegistryParent[]
  institutionId: string
  departments: Array<{ id: string; name: string }>
  programs: Array<{ id: string; name: string; department_id: string }>
  sections: Array<{ id: string; name: string; program_id: string }>
}

export function ParentsClientPage({ initialParents, institutionId, departments, programs, sections }: ParentsClientPageProps) {
  const [parents, setParents] = useState<RegistryParent[]>(initialParents)
  const [search, setSearch] = useState("")
  const [deptFilter, setDeptFilter] = useState("")
  const [progFilter, setProgFilter] = useState("")
  const [secFilter, setSecFilter] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [accessTarget, setAccessTarget] = useState<Parent | null>(null)
  const { toast } = useToast()

  const loadParents = useCallback(async () => {
    setIsLoading(true)
    try {
      const response = await fetch(`/api/parents?institution_id=${institutionId}`)
      if (!response.ok) throw new Error("Failed to load parents")
      const data = await response.json()
      setParents(data)
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to load parents",
        variant: "destructive",
      })
    } finally {
      setIsLoading(false)
    }
  }, [institutionId, toast])

  const confirmAccess = async () => {
    if (!accessTarget) return
    const active = accessTarget.is_active !== true
    setIsLoading(true)
    try {
      await updateParentAccess(accessTarget, active)
      await loadParents()
      setAccessTarget(null)
      toast({ title: active ? "Parent access restored" : "Parent access suspended" })
    } catch (error) {
      toast({
        title: "Could not update parent access",
        description: error instanceof Error ? error.message : "Reload the parent record and retry.",
        variant: "destructive",
      })
    } finally {
      setIsLoading(false)
    }
  }

  const filteredPrograms = programs.filter(p => !deptFilter || p.department_id === deptFilter)
  const filteredSections = sections.filter(s => !progFilter || s.program_id === progFilter)

  const filtered = parents.filter((p) => {
    const searchOk = !search ||
      p.name?.toLowerCase().includes(search.toLowerCase()) ||
      p.email?.toLowerCase().includes(search.toLowerCase())
    const deptOk = !deptFilter || p._departmentIds?.includes(deptFilter)
    const progOk = !progFilter || p._programIds?.includes(progFilter)
    const secOk = !secFilter || p._sectionIds?.includes(secFilter)
    return searchOk && deptOk && progOk && secOk
  })

  return (
    <PageShell>
      <PageHeader
        icon={<Users className="h-5 w-5" />}
        eyebrow="Parent & Guardian Registry"
        title="Parents"
        count={parents.length}
        countLabel="Accounts"
        subtitle="Parent accounts are created automatically when enrolling a student."
      />

      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder="Search by name or email…"
        filters={
          <>
            <FilterSelect
              label="All Departments"
              value={deptFilter}
              onChange={(v) => { setDeptFilter(v); setProgFilter(""); setSecFilter("") }}
              options={departments.map(d => ({ value: d.id, label: d.name }))}
            />
            <FilterSelect
              label="All Programs"
              value={progFilter}
              onChange={(v) => { setProgFilter(v); setSecFilter("") }}
              options={filteredPrograms.map(p => ({ value: p.id, label: p.name }))}
            />
            <FilterSelect
              label="All Sections"
              value={secFilter}
              onChange={setSecFilter}
              options={filteredSections.map(s => ({ value: s.id, label: s.name }))}
            />
          </>
        }
      />

      {/* Info banner */}
      <motion.div variants={itemVariants}>
        <div className="rounded-2xl border border-amber-100/80 bg-amber-50/60 px-5 py-3.5 flex items-start gap-3">
          <span className="text-amber-500 mt-0.5 shrink-0">ℹ️</span>
          <p className="text-sm text-amber-800">
            To add a new parent, go to{" "}
            <span className="font-semibold">Students → New Student</span>{" "}
            and fill in guardian details in Step 3. The parent account will be created and linked automatically.
          </p>
        </div>
      </motion.div>

      <motion.div variants={itemVariants}>
        <ParentList
          parents={filtered}
          isLoading={isLoading}
          onChangeAccess={setAccessTarget}
          onRefresh={loadParents}
        />
      </motion.div>

      <DeleteConfirmDialog
        open={accessTarget !== null}
        onOpenChange={(open) => { if (!open) setAccessTarget(null) }}
        onConfirm={confirmAccess}
        title={accessTarget?.is_active === true ? "Suspend parent access?" : "Restore parent access?"}
        description={accessTarget?.is_active === true
          ? "This blocks the parent’s portal access and keeps the student links for review."
          : "The parent will regain access to students who are still linked. Review those links before restoring access."}
        confirmLabel={accessTarget?.is_active === true ? "Suspend" : "Restore"}
        loadingLabel="Saving…"
        loading={isLoading}
      />
    </PageShell>
  )
}
