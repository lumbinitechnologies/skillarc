"use client"

import { errorMessage as readErrorMessage } from "@/lib/error-message"

import { useState } from "react"
import Link from "next/link"
import { Building2, Plus, Search, Trash2, Upload } from "lucide-react"
import { motion } from "framer-motion"
import { useTerms } from "@/lib/org-type-context"

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.08,
      delayChildren: 0.05,
    },
  },
}

const itemVariants = {
  hidden: { opacity: 0, y: 15 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      type: "spring" as const,
      stiffness: 100,
      damping: 15,
    },
  },
}
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog"
import { BulkImportDialog } from "@/components/import/bulk-import-dialog"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

interface Department {
  id: string
  name: string
}

interface Props {
  initialDepartments: Department[]
  institutionId: string
}

export function DepartmentsClientPage({
  initialDepartments,
  institutionId,
}: Props) {
  const t = useTerms()
  const [departments, setDepartments] = useState<Department[]>(initialDepartments)
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [name, setName] = useState("")
  const [searchQuery, setSearchQuery] = useState("")
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isImportOpen, setIsImportOpen] = useState(false)

  const loadDepartments = async () => {
    const res = await fetch(`/api/departments?institution_id=${institutionId}`)
    const data = await res.json()
    if (!res.ok) throw new Error("Could not refresh departments")
    setDepartments(data)
  }

  const saveDepartment = async () => {
    if (!name.trim() || saving) return
    setSaving(true)
    setError("")
    try {
      const res = await fetch(editing ? `/api/departments/${editing}` : "/api/departments", {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), institution_id: institutionId }),
      })
      if (!res.ok) throw new Error((await res.json()).error || "Could not save department")
      setName("")
      setEditing(null)
      await loadDepartments()
    } catch (err) {
      setError(readErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const triggerDelete = (id: string) => {
    setDeleteId(id)
    setDeleteOpen(true)
  }

  const confirmDelete = async () => {
    if (!deleteId) return
    setIsDeleting(true)
    try {
      const res = await fetch(`/api/departments/${deleteId}`, {
        method: "DELETE",
      })

      const data = await res.json().catch(() => ({}))

      if (res.ok) {
        await loadDepartments()
        setDeleteOpen(false)
        setDeleteId(null)
      } else {
        alert(`Error deleting department: ${data.error || "Failed to delete"}`)
      }
    } catch (err: unknown) {
      console.error("Delete error:", err)
      alert(`Request failed: ${readErrorMessage(err) || "Unknown error"}`)
    } finally {
      setIsDeleting(false)
    }
  }

  const filteredDepartments = departments.filter((dept) =>
    dept.name.toLowerCase().includes(searchQuery.toLowerCase())
  )

  return (
    <motion.div
      variants={containerVariants}
      initial="hidden"
      animate="visible"
      className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-8"
    >
      <motion.div
        variants={itemVariants}
        className="flex flex-col gap-5 rounded-3xl bg-white p-6 shadow-sm md:flex-row md:items-center md:justify-between"
      >
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-indigo-50 text-[#6C63FF]">
            <Building2 className="h-6 w-6" />
          </div>
          <div>
            <p className="text-sm font-medium uppercase tracking-[0.2em] text-[#6C63FF]">
              Institution Structure
            </p>
            <div className="mt-1 flex items-center gap-3">
              <h1 className="text-3xl font-semibold text-slate-900">{t.department_plural}</h1>
              <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-bold text-[#6C63FF]">
                {departments.length} Total
              </span>
            </div>
            <p className="mt-2 text-sm text-slate-500">
              Create and manage {t.department_plural.toLowerCase()} with a cleaner, more consistent workspace.
            </p>
          </div>
        </div>
        <Button
          onClick={() => setIsImportOpen(true)}
          variant="outline"
          className="inline-flex items-center gap-2 rounded-2xl border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          <Upload className="h-4 w-4" />
          Import CSV
        </Button>
      </motion.div>

      <motion.div variants={itemVariants}>
        <Card className="p-6 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{editing ? "Rename" : "Add a new"} {t.department.toLowerCase()}</h2>
            <p className="mt-1 text-sm text-slate-500">
              Keep the institution catalog organized by {t.department.toLowerCase()}.
            </p>
          </div>
          <div className="flex w-full max-w-md flex-col gap-3 sm:flex-row">
            <input
              id="department-name"
              aria-label={`${t.department} name`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={`${t.department} name`}
              className="w-full rounded-2xl bg-slate-50 px-4 py-3 text-sm text-slate-800 outline-none transition focus:bg-white"
            />
            <Button
              onClick={saveDepartment}
              disabled={saving || !name.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[var(--primary)] to-[var(--secondary)] px-5 py-3 text-sm font-semibold text-white shadow-sm hover:shadow-md"
            >
              <Plus className="h-4 w-4" />
              {editing ? "Save name" : "Create"}
            </Button>
            {editing && (
              <Button variant="outline" disabled={saving} onClick={() => {
                setEditing(null)
                setName("")
                setError("")
              }}>Cancel</Button>
            )}
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3 rounded-2xl bg-slate-50/70 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${t.department_plural.toLowerCase()}`}
              className="w-full rounded-xl bg-white px-9 py-2.5 text-sm text-slate-700 outline-none transition focus:bg-white"
            />
          </div>
          <p className="text-sm text-slate-500">
            {filteredDepartments.length} visible
          </p>
        </div>

        <div className="mt-6 overflow-hidden rounded-2xl">
          <Table>
            <TableHeader>
              <TableRow className="bg-slate-50">
                <TableHead className="px-4 py-3">{t.department}</TableHead>
                <TableHead className="w-24 px-4 py-3 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredDepartments.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={2} className="px-4 py-10 text-center text-sm text-slate-500">
                    No {t.department_plural.toLowerCase()} found.
                  </TableCell>
                </TableRow>
              ) : (
                filteredDepartments.map((dept) => (
                  <TableRow key={dept.id} className="!border-0 hover:bg-slate-50/70">
                    <TableCell className="px-4 py-3 font-medium text-slate-800">
                      <Link
                        href={`/dashboard/institution-admin/departments/${dept.id}`}
                        className="text-[#6C63FF] hover:text-[#8B5CF6] transition-colors hover:underline"
                      >
                        {dept.name}
                      </Link>
                    </TableCell>
                    <TableCell className="px-4 py-3 text-right">
                      <Button variant="ghost" size="sm" disabled={saving} onClick={() => {
                        setEditing(dept.id)
                        setName(dept.name)
                        setError("")
                        document.getElementById("department-name")?.focus()
                      }}>Rename</Button>
                      <Button
                        aria-label={`Delete ${dept.name}`}
                        variant="ghost"
                        size="sm"
                        onClick={() => triggerDelete(dept.id)}
                        className="h-8 w-8 p-0 text-red-600 hover:bg-red-50 hover:text-red-700"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
      </motion.div>

      <DeleteConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onConfirm={confirmDelete}
        title={`Delete ${t.department}`}
        description={`Are you sure you want to delete this ${t.department.toLowerCase()}? All academic ${t.program_plural.toLowerCase()}, ${t.section_plural.toLowerCase()}, and student registries belonging to this ${t.department.toLowerCase()} will be impacted.`}
        loading={isDeleting}
      />

      <BulkImportDialog
        open={isImportOpen}
        onOpenChange={setIsImportOpen}
        entity="departments"
        institutionId={institutionId}
        onImported={loadDepartments}
      />
    </motion.div>
  )
}