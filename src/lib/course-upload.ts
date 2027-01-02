import { supabase } from "@/lib/supabase"
import { makePrivateStorageReference } from "@/lib/private-storage"

export async function uploadCourseFile(file: File, folder: string) {
  if (!file.size || file.size > 50 * 1024 * 1024) {
    return { error: "Choose a non-empty file of 50 MB or less." }
  }
  const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-180)
  if (!cleanName) return { error: "Choose a file with a supported name and type." }
  const path = folder + "/" + Date.now() + "_" + cleanName
  const { error } = await supabase.storage.from("assignments").upload(path, file)
  if (error) return { error: "Upload failed. Check your account and try again." }
  const checked = await fetch("/api/storage/assignments", {
    method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({path}),
  })
  if (!checked.ok) return {
    error: checked.status === 415
      ? "Unsupported file type or mismatched content. Choose a document, slide deck, sheet, image or plain text file."
      : "Unable to check the file. Try again.",
  }
  return { reference:makePrivateStorageReference("assignments",path) }
}
