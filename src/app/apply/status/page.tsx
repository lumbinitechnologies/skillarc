import Link from "next/link"
import { ArrowUpRight } from "lucide-react"
import { ApplicationTracker } from "@/components/admissions/application-tracker"

export default function ApplicationStatusPage() {
  return (
    <div className="min-h-screen bg-[#0B132B] text-[#EFEAD8]">
      <header className="border-b border-[#3A6DAF]/30">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-5 py-5">
          <Link href="/apply" className="inline-flex items-center gap-3">
            <img src="/skillarc_logo.svg" alt="SkillArc" className="h-9 w-auto" />
            <span className="hidden text-sm font-bold text-[#EAAD62] sm:inline">Admissions</span>
          </Link>
          <Link href="/apply" className="inline-flex items-center gap-1 rounded-full border border-[#3A6DAF] px-4 py-2 text-sm font-bold">
            Browse colleges <ArrowUpRight className="h-4 w-4" />
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-10">
        <h1 className="text-sm font-bold uppercase tracking-widest text-[#EAAD62]">Application status and offers</h1>
        <ApplicationTracker />
      </main>
    </div>
  )
}
