import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters"
import { extractText } from "unpdf"
import { errorMessage } from "@/lib/error-message"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { KNOWLEDGE_BUCKET, KNOWLEDGE_MAX_FILE_BYTES, sha256 } from "@/lib/knowledge/service"
import { embedKnowledgeMany } from "@/lib/knowledge/embeddings"
import { knowledgeEmbeddingDimensions, knowledgeEmbeddingModel, knowledgeEmbeddingProfile, knowledgeEmbeddingProvider, knowledgeEmbeddingRevision } from "@/lib/knowledge/config"
import type { SupabaseClient } from "@supabase/supabase-js"
import mammoth from "mammoth"

const CLAIM_LIMIT = 5
const LEASE_SECONDS = 240
const CHUNK_SIZE = 800
const CHUNK_OVERLAP = 120
const MAX_CHUNKS = 2000
const MAX_EXTRACTED_CHARACTERS = 2_000_000
const INSERT_BATCH_SIZE = 100

export type KnowledgeIngestionJob = {
  id: string
  document_id: string
  attempts: number
  max_attempts: number
}

type KnowledgeDocument = {
  id: string
  organization_id: string | null
  institution_id: string | null
  department_id: string | null
  subject_id: string | null
  section_id: string | null
  owner_id: string | null
  title: string
  original_filename: string
  storage_bucket: string
  storage_path: string | null
  visibility: string
  allowed_roles: string[]
  document_version: number
  source_type: "upload" | "assignment" | "legacy"
  source_id: string | null
  content_hash: string | null
  mime_type: string | null
}

export function normalizeExtractedText(text: string): string {
  const normalized = text
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .trim()
  if (!normalized) throw new Error("The document contains no extractable text")
  if (normalized.length > MAX_EXTRACTED_CHARACTERS) {
    throw new Error(`The extracted document is too large (maximum ${MAX_EXTRACTED_CHARACTERS} characters)`)
  }
  return normalized
}

export async function extractKnowledgeText(bytes: Uint8Array, mimeType: string | null, filename: string): Promise<string> {
  const extension = filename.split(".").pop()?.toLowerCase()
  if (mimeType === "text/plain" || extension === "txt") {
    return normalizeExtractedText(new TextDecoder().decode(bytes))
  }

  if (mimeType === "application/pdf" || extension === "pdf") {
    const result = await extractText(bytes, { mergePages: true })
    return normalizeExtractedText(result.text)
  }

  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || extension === "docx") {
    const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes) })
    return normalizeExtractedText(result.value)
  }

  throw new Error("Unsupported document format")
}

export async function splitKnowledgeText(text: string): Promise<string[]> {
  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: CHUNK_SIZE,
    chunkOverlap: CHUNK_OVERLAP,
  })
  const chunks = await splitter.splitText(text)
  if (!chunks.length) throw new Error("The document produced no searchable chunks")
  if (chunks.length > MAX_CHUNKS) throw new Error(`The document has too many chunks (maximum ${MAX_CHUNKS})`)
  return chunks
}

export function assertEmbeddingDimensions(embeddings: number[][], dimensions = knowledgeEmbeddingDimensions()): void {
  if (embeddings.length === 0 || embeddings.some((embedding) => embedding.length !== dimensions)) {
    throw new Error(`Embedding provider returned vectors that are not ${dimensions}-dimensional`)
  }
}

async function sourceText(admin: SupabaseClient, document: KnowledgeDocument): Promise<{ text: string; mimeType: string; filename: string } | null> {
  if (document.source_type === "assignment") {
    const assignmentId = document.source_id?.split(":", 1)[0]
    if (!assignmentId) throw new Error("Assignment knowledge document has no source assignment")
    const { data, error } = await admin.from("assignments").select("title, description, type, subject_id, section_ids").eq("id", assignmentId).maybeSingle()
    if (error) throw error
    if (!data || !["material", "syllabus"].includes(data.type?.toLowerCase() ?? "") || data.subject_id !== document.subject_id) return null
    const sections: string[] = data.section_ids ?? []
    if (document.section_id ? !sections.includes(document.section_id) : sections.length > 0) return null
    const content = `${data.title}\n\n${data.description ?? ""}`.trim()
    if (document.content_hash && document.content_hash !== sha256(content)) return null
    return {
      text: normalizeExtractedText(content),
      mimeType: "text/plain",
      filename: document.original_filename,
    }
  }

  if (!document.storage_path) throw new Error("Knowledge document has no approved storage object")
  const { data, error } = await admin.storage.from(document.storage_bucket || KNOWLEDGE_BUCKET).download(document.storage_path)
  if (error || !data) throw error ?? new Error("Failed to download the source document")
  if (data.size > KNOWLEDGE_MAX_FILE_BYTES) throw new Error("The stored document exceeds the 50 MB size limit")
  const bytes = new Uint8Array(await data.arrayBuffer())
  if (document.source_type === "upload" && document.content_hash && sha256(bytes) !== document.content_hash) {
    throw new Error("The stored file no longer matches the uploaded document")
  }
  return {
    text: await extractKnowledgeText(bytes, document.mime_type, document.original_filename),
    mimeType: document.mime_type || "application/octet-stream",
    filename: document.original_filename,
  }
}

function claimedJob(data: unknown): KnowledgeIngestionJob[] {
  if (!Array.isArray(data)) return []
  return data.filter((job): job is KnowledgeIngestionJob => {
    if (!job || typeof job !== "object") return false
    const candidate = job as Partial<KnowledgeIngestionJob>
    return typeof candidate.id === "string" && typeof candidate.document_id === "string"
  })
}

async function failJob(admin: SupabaseClient, job: KnowledgeIngestionJob, workerId: string, error: unknown): Promise<void> {
  const message = errorMessage(error) || "Unable to process the document"
  const { error: failError } = await admin.rpc("fail_knowledge_ingestion_job", {
    p_job_id: job.id,
    p_worker_id: workerId,
    p_error: message,
  })
  if (failError) console.error("Failed to update knowledge ingestion job", job.id, failError)
}

async function processJob(admin: SupabaseClient, job: KnowledgeIngestionJob, workerId: string): Promise<void> {
  const lease = { p_job_id: job.id, p_worker_id: workerId }
  const { data, error: beginError } = await admin.rpc("begin_knowledge_ingestion_job", lease)
  if (beginError) throw beginError
  // An empty result means the database closed an obsolete job under the lease.
  const document: KnowledgeDocument | undefined = data[0]
  if (!document) return

  let leaseError: Error | null = null
  const leaseHeartbeat = setInterval(() => {
    void admin
      .rpc("renew_knowledge_ingestion_job", {
        ...lease,
        p_lease_seconds: LEASE_SECONDS,
      })
      .then(({ error }) => {
        if (error) leaseError = error
      })
  }, 60_000)

  try {
    const source = await sourceText(admin, document)
    if (!source) {
      const { error } = await admin.rpc("finish_knowledge_ingestion_job", { ...lease, p_metadata: null })
      if (error) throw error
      return
    }

    const chunks = await splitKnowledgeText(source.text)
    // Only one batch of vectors is retained. Database locks never span a model
    // call. Each write verifies ownership again, even if no heartbeat fired.
    for (let offset = 0; offset < chunks.length; offset += INSERT_BATCH_SIZE) {
      if (leaseError) throw leaseError
      const batch = chunks.slice(offset, offset + INSERT_BATCH_SIZE)
      const embeddings = await embedKnowledgeMany(batch)
      assertEmbeddingDimensions(embeddings)
      if (leaseError) throw leaseError
      const { data: written, error } = await admin.rpc("write_knowledge_ingestion_batch", {
        ...lease,
        p_offset: offset,
        p_chunks: batch.map((content, index) => ({ content, embedding: embeddings[index] })),
      })
      if (error) throw error
      if (written === false) return // Archived during extraction.
    }

    if (leaseError) throw leaseError
    const { error: finalizeError } = await admin.rpc("finish_knowledge_ingestion_job", {
      ...lease,
      p_metadata: {
        embedding_provider: knowledgeEmbeddingProvider(),
        embedding_model: knowledgeEmbeddingModel(),
        embedding_revision: knowledgeEmbeddingRevision(),
        embedding_dimensions: knowledgeEmbeddingDimensions(),
        embedding_profile: knowledgeEmbeddingProfile(),
      },
    })
    if (finalizeError) throw finalizeError
  } finally {
    clearInterval(leaseHeartbeat)
  }
}

export async function runKnowledgeWorker(admin = createSupabaseAdminClient()): Promise<{ claimed: number; completed: number; failed: number }> {
  const attempted: string[] = []
  let completed = 0
  let failed = 0
  while (attempted.length < CLAIM_LIMIT) {
    // Waiting jobs keep their attempts and their entire lease. Do not consume
    // a second attempt if another document takes longer than the retry delay.
    const workerId = crypto.randomUUID()
    const { data, error } = await admin.rpc("claim_knowledge_ingestion_jobs", {
      p_limit: 1,
      p_worker_id: workerId,
      p_lease_seconds: LEASE_SECONDS,
      p_exclude: [...attempted],
    })
    if (error) throw error
    const [job] = claimedJob(data)
    if (!job) break
    attempted.push(job.id)
    try {
      await processJob(admin, job, workerId)
      completed += 1
    } catch (error) {
      failed += 1
      await failJob(admin, job, workerId, error)
      console.error("Knowledge ingestion failed", {
        jobId: job.id,
        documentId: job.document_id,
        error,
      })
    }
  }
  return { claimed: attempted.length, completed, failed }
}

export const knowledgeWorkerInternals = { processJob, sourceText }
