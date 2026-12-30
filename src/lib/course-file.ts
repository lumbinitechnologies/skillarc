import { hasHeader } from "./file-header"
import { fileType } from "../modules/admissions/file-rules"

export const maxCourseFileBytes = 50 * 1024 * 1024

const textExtensions = new Set([
  "txt", "md", "csv", "tsv", "json", "py", "js", "ts", "java", "c", "h", "cpp", "hpp",
  "rb", "go", "cs", "rs", "php", "kt", "swift", "sql", "r", "ipynb", "css", "tex",
])

export function isCourseText(name:string) {
  return textExtensions.has(name.toLowerCase().split(".").pop() ?? "")
}

export function validCourseBytes(name: string, mime: string, bytes: Buffer) {
  if (!bytes.length || bytes.length > maxCourseFileBytes || /[\\/]/.test(name)) return false
  const ext = name.toLowerCase().split(".").pop() ?? ""
  const type = mime.split(";")[0].toLowerCase()
  if (isCourseText(name)) {
    if (!/^(text\/(?!html)|application\/(json|javascript|x-\w+|octet-stream|typescript|sql))/.test(type)) return false
    if (bytes.includes(0)) return false
    try {
      return Boolean(new TextDecoder("utf-8",{fatal:true}).decode(bytes).trim())
    } catch {
      return false
    }
  }
  if (ext === "pptx" || ext === "xlsx") {
    const part = ext === "pptx" ? "ppt/presentation.xml" : "xl/workbook.xml"
    const format = ext === "pptx" ? "presentationml.presentation" : "spreadsheetml.sheet"
    return type === "application/vnd.openxmlformats-officedocument." + format &&
      bytes.subarray(0,4).toString("hex") === "504b0304" &&
      bytes.includes("[Content_Types].xml") && bytes.includes(part)
  }
  return type === fileType(name) && hasHeader(type,bytes)
}
