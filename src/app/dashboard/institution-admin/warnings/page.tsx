import { redirect } from "next/navigation"
import { getCurrentUserContext } from "@/lib/user-context"
import { studentAttendanceRate } from "@/modules/attendance/student-rate"
import { getAttendanceAdvisories } from "../../faculty/attendance/actions"

export default async function WarningsPage() {
  const actor = await getCurrentUserContext()
  if (!actor) redirect("/auth/login")
  if (!actor.is_active || actor.isImpersonating || actor.role !== "INSTITUTION_ADMIN" || !actor.institution_id)
    redirect("/dashboard")

  const students = await getAttendanceAdvisories()
  if (!students) redirect("/dashboard/institution-admin/attendance")
  return (
    <section aria-labelledby="advisory-title" className="space-y-5">
      <header className="space-y-2">
        <h1 id="advisory-title" className="text-2xl font-bold text-slate-900">Attendance advisories</h1>
        <p className="max-w-3xl text-sm text-slate-600">
          Active students below 80% across marked classes at this campus. This private staff list
          updates as marks change. It sends no notices and has no effect on academic standing.
        </p>
      </header>
      {students.length === 0 ? (
        <p role="status" className="rounded-2xl border bg-white p-6">No students below 80%.</p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border bg-white">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Current campus attendance below the staff advisory threshold</caption>
            <thead className="bg-slate-50 text-slate-600">
              <tr>{["Student", "Registration", "Classes attended", "Attendance"].map(text =>
                <th className="p-4" scope="col" key={text}>{text}</th>)}</tr>
            </thead>
            <tbody>
              {students.map(student => (
                <tr key={student.id} className="border-t">
                  <th scope="row" className="p-4 font-semibold">{student.name || "Student"}</th>
                  <td className="p-4">{student.registration_number || "Unassigned"}</td>
                  <td className="p-4 tabular-nums">{student.attended} of {student.total}</td>
                  <td className="p-4 font-semibold tabular-nums text-amber-800">
                    {studentAttendanceRate(student.attended, student.total)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
