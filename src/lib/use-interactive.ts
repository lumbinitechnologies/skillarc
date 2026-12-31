"use client"
import { useSyncExternalStore } from "react"

const subscribe = () => () => {}
const interactive = () => true
const rendering = () => false

// Server HTML can be usable before React has attached form handlers. Do not
// allow a change that the application cannot capture yet.
export function useInteractive() {
  return useSyncExternalStore(subscribe, interactive, rendering)
}
