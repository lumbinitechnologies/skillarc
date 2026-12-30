import "server-only"

// Only the disposable Playwright runner supplies this three-part binding.
// Server-only fixed paths, bounded requests, no redirect or provider fallback.
export function localSimulationEnabled() {
  return process.env.NEXT_PUBLIC_SUPABASE_URL === "http://127.0.0.1:58521"
    && process.env.NEXT_PUBLIC_APP_URL === "http://127.0.0.1:38521"
    && process.env.SKILLARC_SIMULATION_KEY?.startsWith("fixture_") === true
}

export async function simulateLocal(kind:"code" | "comparison" | "practice",payload:Record<string,unknown>):Promise<unknown> {
  if (!localSimulationEnabled()) throw new Error("Simulation unavailable")
  const result=await fetch("http://127.0.0.1:38524/simulation/"+kind,{
    method:"POST",
    headers:{
      "Content-Type":"application/json",
      Authorization:"Bearer "+process.env.SKILLARC_SIMULATION_KEY,
    },
    redirect:"error",
    cache:"no-store",
    signal:AbortSignal.timeout(3000),
    body:JSON.stringify(payload),
  })
  if(!result.ok) throw new Error("Simulation interrupted")
  return result.json()
}
