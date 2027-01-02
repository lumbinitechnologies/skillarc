// Verify the container before decoding either in the browser or on the server.
// Vector markup with an image extension must not reach either raster renderer.
export function fileFormat(file: Pick<File, "name" | "type">, bytes: Uint8Array) {
  const hex = Array.from(bytes.subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("")
  if (file.type === "image/png" && /\.png$/i.test(file.name) && hex === "89504e470d0a1a0a") return "png"
  if (file.type === "image/jpeg" && /\.jpe?g$/i.test(file.name) && hex.startsWith("ffd8ff")) return "jpeg"
  if (file.type === "image/gif" && /\.gif$/i.test(file.name) && /^(474946383761|474946383961)/.test(hex))
    return "gif"
  if (
    file.type === "image/webp" &&
    /\.webp$/i.test(file.name) &&
    hex.startsWith("52494646") &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  )
    return "webp"
  return null
}
