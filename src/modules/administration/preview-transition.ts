import { previewPage } from "./preview"

// Changing scope must replace the whole document. This discards any prefetched
// dashboard tree and caches owned by the previous user context.
export function replacePreview(active: boolean) {
  const destination = active ? previewPage : "/dashboard/super-admin"
  window.location.replace(new URL(destination, window.location.origin).href)
}
