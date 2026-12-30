// Advisory peer comparison. Limit the two quadratic signals for longer text.
const MAX_COMPARE_LENGTH = 1024

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "if", "then", "else", "when",
  "while", "for", "to", "of", "in", "on", "at", "by", "with", "from",
  "into", "about", "over", "under", "between", "through", "after", "before",
  "during", "because", "that", "this", "these", "those", "is", "are", "was",
  "were", "be", "been", "being", "it", "its", "their", "our", "your", "we",
  "you", "they", "he", "she", "i", "as", "so", "not", "no", "yes", "can",
  "could", "should", "would", "may", "might", "must", "have", "has", "had",
  "do", "does", "did", "will", "just", "very", "more", "most", "same",
  "such", "than", "also", "there", "here", "using", "used", "use", "each",
  "every", "any", "all", "some", "one", "two", "three", "four", "five"
])

function normalizeForComparison(input: string) {
  return (input || "")
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function removeStopWords(input: string): string[] {
  return normalizeForComparison(input)
    .split(" ")
    .filter(token => token && !STOP_WORDS.has(token))
}

function tokenize(input: string): string[] {
  return removeStopWords(input)
}

function truncateForEditDistance(input: string): string {
  return input.length > MAX_COMPARE_LENGTH ? input.slice(0, MAX_COMPARE_LENGTH) : input
}

/**
 * Classic Levenshtein edit-distance ratio. Best at catching near-identical
 * short answers with only minor edits (typos, small substitutions).
 */
function calculateFuzzRatio(str1: string, str2: string): number {
  const s1 = truncateForEditDistance((str1 || "").trim().toLowerCase())
  const s2 = truncateForEditDistance((str2 || "").trim().toLowerCase())
  if (s1 === s2) return 100
  if (!s1 || !s2) return 0

  const m = s1.length
  const n = s2.length

  const costs = Uint16Array.from({ length:n+1 },(_,j)=>j)
  for (let i=1; i<=m; i++) {
    let prior = costs[0]
    costs[0] = i
    for (let j=1; j<=n; j++) {
      const saved = costs[j]
      costs[j] = s1[i-1] === s2[j-1] ? prior
        : Math.min(prior,costs[j],costs[j-1]) + 1
      prior = saved
    }
  }
  return Math.round(100 * (1 - costs[n] / Math.max(m,n)))
}

/**
 * N-gram ("shingle") Jaccard similarity. Instead of comparing single words
 * (which two unrelated essays about the same topic will naturally share a
 * lot of), this compares overlapping runs of k consecutive words. Shared
 * 5-word phrases are a very strong signal of copied *phrasing*, and it
 * still catches copying even when sentences elsewhere have been reordered
 * or reworded. This is the same family of technique used by MOSS-style
 * plagiarism detectors.
 */
function calculateShingleJaccard(str1: string, str2: string): number {
  const tokens1 = tokenize(str1)
  const tokens2 = tokenize(str2)
  if (!tokens1.length || !tokens2.length) return 0

  // Adapt shingle size to available tokens so very short answers still
  // produce a meaningful (non-empty) shingle set.
  const k = Math.max(1, Math.min(5, tokens1.length, tokens2.length))

  const shingle = (tokens: string[]) => {
    const set = new Set<string>()
    for (let i = 0; i <= tokens.length - k; i++) {
      set.add(tokens.slice(i, i + k).join(" "))
    }
    return set
  }

  const set1 = shingle(tokens1)
  const set2 = shingle(tokens2)
  if (!set1.size || !set2.size) return 0

  let common = 0
  for (const s of set1) if (set2.has(s)) common++
  const union = set1.size + set2.size - common

  if (!union) return 0
  return Math.round((common / union) * 100)
}

/**
 * Sentence overlap ratio. Two essays that copied the same paragraphing or
 * same sentence structure will produce a strong signal here, even when a
 * few words are swapped.
 */
function calculateSentenceOverlap(str1: string, str2: string): number {
  const sentences1 = str1.split(/[.!?]+/).map(normalizeForComparison)
    .filter(Boolean)

  const sentences2 = str2.split(/[.!?]+/).map(normalizeForComparison)
    .filter(Boolean)

  if (!sentences1.length || !sentences2.length) return 0

  const set1 = new Set(sentences1)
  const set2 = new Set(sentences2)
  let common = 0
  for (const sentence of set1) if (set2.has(sentence)) common++

  const union = new Set([...sentences1, ...sentences2]).size
  if (!union) return 0

  return Math.round((common / union) * 100)
}

/**
 * Keyword Jaccard ratio after stop-word removal. This is cleaner than raw
 * token-overlap because it rewards substantive content overlap instead of
 * common filler words. Useful for short descriptive answers.
 */
function calculateKeywordJaccard(str1: string, str2: string): number {
  const tokens1 = new Set(removeStopWords(str1))
  const tokens2 = new Set(removeStopWords(str2))

  if (!tokens1.size || !tokens2.size) return 0

  let common = 0
  for (const token of tokens1) if (tokens2.has(token)) common++

  const union = new Set([...tokens1, ...tokens2]).size
  if (!union) return 0

  return Math.round((common / union) * 100)
}

/**
 * Cosine similarity over term-frequency vectors. Robust to word order and
 * catches matching vocabulary/content distribution even under light
 * paraphrasing, complementing the phrase-level shingle check above.
 */
function calculateCosineSimilarity(str1: string, str2: string): number {
  const tokens1 = tokenize(str1)
  const tokens2 = tokenize(str2)
  if (!tokens1.length || !tokens2.length) return 0

  const freq = (tokens: string[]) => {
    const map = new Map<string, number>()
    for (const t of tokens) map.set(t, (map.get(t) || 0) + 1)
    return map
  }

  const freq1 = freq(tokens1)
  const freq2 = freq(tokens2)

  let dot = 0
  for (const [term, count] of freq1) {
    const other = freq2.get(term)
    if (other) dot += count * other
  }

  const norm = (map: Map<string, number>) =>
    Math.sqrt([...map.values()].reduce((sum, c) => sum + c * c, 0))

  const denom = norm(freq1) * norm(freq2)
  if (!denom) return 0

  return Math.round((dot / denom) * 100)
}

/**
 * Longest common substring, expressed as a ratio of the shorter input's
 * length. Directly catches large verbatim copy-pasted blocks, which the
 * other metrics can under-report on long documents where only a section
 * was copied.
 */
function calculateLongestCommonSubstringRatio(str1: string, str2: string): number {
  const s1 = truncateForEditDistance(normalizeForComparison(str1))
  const s2 = truncateForEditDistance(normalizeForComparison(str2))
  if (!s1 || !s2) return 0

  const m = s1.length
  const n = s2.length
  let longest = 0

  // Rolling two-row DP to keep memory bounded.
  let prev = new Uint16Array(n+1)
  let curr = new Uint16Array(n+1)
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) {
        curr[j] = prev[j - 1] + 1
        if (curr[j] > longest) longest = curr[j]
      } else {
        curr[j] = 0
      }
    }
    const old = prev
    prev = curr
    curr = old
  }

  const shorter = Math.min(m, n)
  if (!shorter) return 0
  return Math.round((longest / shorter) * 100)
}

/**
 * Weighted blend of six signals, floored by the single strongest
 * signal. Flooring matters: e.g. a submission that copied one big paragraph
 * verbatim into an otherwise original essay should score high on LCS even
 * if shingle/cosine dilute it across the rest of the (original) content.
 */
export function calculateSimilarityScore(str1: string, str2: string): number {
  if (!str1.trim() || !str2.trim()) return 0
  if (str1.trim() === str2.trim()) return 100
  const shingleJaccard = calculateShingleJaccard(str1, str2)
  const cosine = calculateCosineSimilarity(str1, str2)
  const lcsRatio = calculateLongestCommonSubstringRatio(str1, str2)
  const fuzz = calculateFuzzRatio(str1, str2)
  const sentenceOverlap = calculateSentenceOverlap(str1, str2)
  const keywordJaccard = calculateKeywordJaccard(str1, str2)

  const weighted =
    shingleJaccard * 0.3 +
    cosine * 0.18 +
    lcsRatio * 0.22 +
    fuzz * 0.12 +
    sentenceOverlap * 0.1 +
    keywordJaccard * 0.08

  const strongestSignal = Math.max(
    shingleJaccard,
    cosine,
    lcsRatio,
    fuzz,
    sentenceOverlap,
    keywordJaccard
  )

  return Math.min(99, Math.round(Math.max(weighted, strongestSignal * 0.9)))
}
