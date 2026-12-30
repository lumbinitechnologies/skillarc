// Check declared formats against their containers. These checks are separate
// from the scanner required for production by the document storage policy.
export function hasHeader(type: string, bytes: Buffer) {
  const header = bytes.subarray(0, 8).toString("hex")
  switch (type) {
    case "image/png": return header === "89504e470d0a1a0a" && bytes.subarray(-8, -4).toString() === "IEND"
    case "image/jpeg": return header.startsWith("ffd8ff") && bytes.subarray(-2).toString("hex") === "ffd9"
    case "application/pdf": return header.startsWith("255044462d") && bytes.subarray(-1024).includes("%%EOF")
    case "application/msword": return header === "d0cf11e0a1b11ae1" && bytes.length >= 512
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return header.startsWith("504b0304") && bytes.includes("[Content_Types].xml") && bytes.includes("word/document.xml")
    default: return false
  }
}
