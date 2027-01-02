import assert from "node:assert/strict"
import test from "node:test"
import type { SupabaseClient } from "@supabase/supabase-js"
import { sha256 } from "@/lib/knowledge/service"
import { knowledgeWorkerInternals, runKnowledgeWorker } from "./worker"

test("worker claims just in time and excludes failed attempts for this run", async (t) => {
  t.mock.method(console, "error", () => {})
  const events: string[] = []
  const attempts: string[] = []
  const tokens = new Set<string>()
  const admin = {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "claim_knowledge_ingestion_jobs") {
        assert.deepEqual(args.p_exclude, attempts)
        assert.equal(args.p_limit, 1)
        assert.equal(args.p_lease_seconds, 240)
        const id = String(attempts.length + 1)
        attempts.push(id)
        tokens.add(String(args.p_worker_id))
        events.push("claim " + id)
        return { data: [{ id, document_id: "doc-" + id }] }
      }
      if (name === "begin_knowledge_ingestion_job") {
        events.push("begin " + args.p_job_id)
        if (args.p_job_id === "1") return { error: new Error("synthetic fault") }
        return { data: [] } // Obsolete document closed in SQL.
      }
      if (name === "fail_knowledge_ingestion_job") {
        events.push("fail " + args.p_job_id)
        return { data: [{ status: "queued" }] }
      }
      throw new Error("Unexpected RPC " + name)
    },
  } as unknown as SupabaseClient
  assert.deepEqual(await runKnowledgeWorker(admin), { claimed: 5, completed: 4, failed: 1 })
  assert.equal(tokens.size, 5)
  assert.deepEqual(events, [
    "claim 1", "begin 1", "fail 1", "claim 2", "begin 2", "claim 3", "begin 3",
    "claim 4", "begin 4", "claim 5", "begin 5",
  ])
})

test("worker stops at a rejected lease between bounded batches and never publishes", async (t) => {
  const simulation = {
    SKILLARC_KNOWLEDGE_SIMULATION: "1",
    SKILLARC_SIMULATION_KEY: "fixture_lease",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:58521",
    NEXT_PUBLIC_APP_URL: "http://127.0.0.1:38521",
  }
  for (const [key, value] of Object.entries(simulation)) {
    const previous = process.env[key]
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
    process.env[key] = value
  }
  const text = "synthetic ".repeat(15_000)
  const batches: number[] = []
  const admin = {
    storage: { from: () => ({ download: async () => ({ data: new Blob([text]) }) }) },
    async rpc(name: string, args: Record<string, unknown>) {
      assert.equal(args.p_worker_id, "A")
      assert.equal(args.p_job_id, "job")
      if (name === "begin_knowledge_ingestion_job") {
        return { data: [{
          id: "doc", source_type: "upload", original_filename: "synthetic.txt", storage_path: "synthetic.txt",
          mime_type: "text/plain", content_hash: sha256(text),
        }] }
      }
      assert.equal(name, "write_knowledge_ingestion_batch")
      assert.equal(args.p_offset, batches.length * 100)
      const chunks = args.p_chunks as { embedding: number[] }[]
      assert.ok(chunks.every(chunk => chunk.embedding.length === 384))
      batches.push(chunks.length)
      return batches.length === 1 ? { data: true } : { error: new Error("lease lost") }
    },
  } as unknown as SupabaseClient
  await assert.rejects(knowledgeWorkerInternals.processJob(admin, {
    id: "job", document_id: "doc", attempts: 1, max_attempts: 5,
  }, "A"), /lease lost/)
  assert.deepEqual(batches, [100, 100])
})
