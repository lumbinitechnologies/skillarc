// The public application wizard advertises 15 MiB per file.
export const applicationFileLimit = 15 * 1024 * 1024
export const applicationBatchLimit = 60 * 1024 * 1024
const supported = new Map([
  ["pdf", "application/pdf"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["doc", "application/msword"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
])

export function fileType(name: string) {
  const extension = name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()
  return extension ? supported.get(extension) : undefined
}

export function validApplicationFile(name: string, type: string, size: number) {
  return name.length <= 180 && !/[\\/]/.test(name) && !Array.from(name).some(char => char < " ") && size > 0 &&
    size <= applicationFileLimit && Boolean(type) && fileType(name) === type.toLowerCase()
}
