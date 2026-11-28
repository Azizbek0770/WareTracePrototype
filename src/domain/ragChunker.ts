export const LOCAL_EMBEDDING_MODEL = 'waretrace-local-hash-bm25-v1';
export const LOCAL_EMBEDDING_DIM = 128;

export interface ParsedChunk {
  chunkIndex: number;
  sectionHeading: string;
  lineStart: number;
  lineEnd: number;
  content: string;
  embedding: number[];
}

export interface StoredChunkRecord {
  id: string;
  documentId: string;
  documentTitle: string;
  filename: string;
  sectionHeading: string;
  lineStart: number;
  lineEnd: number;
  content: string;
  embedding: number[];
  embeddingModel: string;
  embeddingDim: number;
}

export interface ScoredChunk {
  chunk: StoredChunkRecord;
  score: number;
}

const STOPWORDS = new Set([
  'is', 'of', 'in', 'to', 'on', 'at', 'by', 'an', 'be', 'do', 'it', 'or', 'as',
  'if', 'no', 'so', 'up', 'we', 'he', 'me', 'my', 'us', 'am', 'of', 'its', 'may',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was',
  'were', 'will', 'shall', 'must', 'have', 'has', 'had', 'not', 'but', 'can',
  'all', 'any', 'per', 'via', 'when', 'where', 'what', 'how', 'who', 'why',
  'your', 'their', 'our', 'about', 'after', 'before', 'under', 'over', 'around',
  'should', 'would', 'could', 'between', 'during', 'through', 'without', 'within',
]);

export function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\-_/\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

function fnv1aHash(token: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/**
 * Computes a deterministic local feature-hashed embedding vector (dim = 128)
 * combining unigrams, bigrams, and character trigrams for robust local semantic & lexical match.
 */
export function computeLocalEmbedding(text: string, dim = LOCAL_EMBEDDING_DIM): number[] {
  const vec = new Float64Array(dim);
  const tokens = tokenizeText(text);

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const h1 = fnv1aHash(tok);
    const sign1 = (h1 & 1) === 0 ? 1 : -1;
    vec[h1 % dim] += 1.6 * sign1;

    // Bigram
    if (i + 1 < tokens.length) {
      const bigram = `${tok}_${tokens[i + 1]}`;
      const hb = fnv1aHash(bigram, 1469598103);
      vec[hb % dim] += 1.1 * ((hb & 1) === 0 ? 1 : -1);
    }

    // Character trigrams for morphological tolerance (shortage/shortages, reconcile/reconciliation)
    if (tok.length >= 4) {
      for (let c = 0; c <= tok.length - 3; c++) {
        const tri = tok.slice(c, c + 3);
        const ht = fnv1aHash(tri, 374761393);
        vec[ht % dim] += 0.35 * ((ht & 1) === 0 ? 1 : -1);
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < dim; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm === 0) return Array.from(vec);
  return Array.from(vec, (v) => Number((v / norm).toFixed(5)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/**
 * Verifies index compatibility before retrieval. Rejects mismatched embedding models or dimensions
 * rather than silently corrupting similarity rankings.
 */
export function verifyIndexCompatibility(
  chunks: Array<{ embeddingModel: string; embeddingDim: number }>,
  expectedModel = LOCAL_EMBEDDING_MODEL,
  expectedDim = LOCAL_EMBEDDING_DIM,
): { compatible: boolean; error?: string } {
  for (const c of chunks) {
    if (c.embeddingModel !== expectedModel || c.embeddingDim !== expectedDim) {
      return {
        compatible: false,
        error: `Incompatible knowledge index detected: expected ${expectedModel} (${expectedDim}d), found ${c.embeddingModel} (${c.embeddingDim}d). Re-index required.`,
      };
    }
  }
  return { compatible: true };
}

/**
 * Heading-aware document parser that preserves exact 1-based line numbers
 * so citations never invent page numbers or ungrounded policy references.
 */
export function chunkDocumentText(rawText: string, maxLinesPerChunk = 16): ParsedChunk[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const sections: Array<{ heading: string; lineStart: number; lines: string[] }> = [];
  let currentHeading = 'Document Overview';
  let currentStart = 1;
  let currentLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/) || line.match(/^(\d+\.\s+[A-Z][^\n]{3,80})$/);
    if (headingMatch && currentLines.some((l) => l.trim().length > 0)) {
      sections.push({
        heading: currentHeading,
        lineStart: currentStart,
        lines: currentLines,
      });
      currentHeading = headingMatch[1].trim();
      currentStart = lineNum;
      currentLines = [line];
    } else {
      if (headingMatch && currentLines.every((l) => l.trim().length === 0)) {
        currentHeading = headingMatch[1].trim();
        currentStart = lineNum;
      }
      currentLines.push(line);
    }
  }

  if (currentLines.some((l) => l.trim().length > 0)) {
    sections.push({
      heading: currentHeading,
      lineStart: currentStart,
      lines: currentLines,
    });
  }

  const chunks: ParsedChunk[] = [];
  let chunkIndex = 0;

  for (const sec of sections) {
    for (let offset = 0; offset < sec.lines.length; offset += maxLinesPerChunk) {
      const slice = sec.lines.slice(offset, offset + maxLinesPerChunk);
      const content = slice.join('\n').trim();
      if (!content) continue;
      const lineStart = sec.lineStart + offset;
      const lineEnd = sec.lineStart + offset + slice.length - 1;
      chunks.push({
        chunkIndex,
        sectionHeading: sec.heading,
        lineStart,
        lineEnd,
        content,
        embedding: computeLocalEmbedding(`${sec.heading}\n${content}`),
      });
      chunkIndex += 1;
    }
  }

  return chunks;
}

/**
 * Hybrid retrieval combining local cosine vector similarity + exact BM25-style lexical overlap.
 */
export function retrieveRelevantChunks(
  query: string,
  corpus: StoredChunkRecord[],
  topK = 4,
): { compatible: boolean; error?: string; results: ScoredChunk[] } {
  const compat = verifyIndexCompatibility(corpus);
  if (!compat.compatible) {
    return { compatible: false, error: compat.error, results: [] };
  }
  if (corpus.length === 0 || !query.trim()) {
    return { compatible: true, results: [] };
  }

  const qVec = computeLocalEmbedding(query);
  const qTokens = tokenizeText(query);
  const qTokenSet = new Set(qTokens);

  // Document frequency for IDF weighting
  const df = new Map<string, number>();
  const docTokensList = corpus.map((c) => {
    const toks = tokenizeText(`${c.documentTitle} ${c.sectionHeading} ${c.content}`);
    const unique = new Set(toks);
    for (const u of unique) df.set(u, (df.get(u) ?? 0) + 1);
    return toks;
  });

  const avgLen =
    docTokensList.reduce((acc, t) => acc + t.length, 0) / Math.max(1, docTokensList.length);
  const N = corpus.length;
  const k1 = 1.2;
  const b = 0.75;

  const scored: ScoredChunk[] = corpus.map((chunk, idx) => {
    const docToks = docTokensList[idx];
    const tf = new Map<string, number>();
    for (const t of docToks) tf.set(t, (tf.get(t) ?? 0) + 1);

    let bm25 = 0;
    let exactHits = 0;
    for (const qt of qTokenSet) {
      const freq = tf.get(qt) ?? 0;
      if (freq > 0) {
        exactHits += 1;
        const docFreq = df.get(qt) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        bm25 += (idf * (freq * (k1 + 1))) / (freq + k1 * (1 - b + (b * docToks.length) / avgLen));
      }
    }

    const vecSim = Math.max(0, cosineSimilarity(qVec, chunk.embedding));
    const normBm25 = bm25 / (bm25 + 2.5);
    const coverageBonus = qTokenSet.size > 0 ? exactHits / qTokenSet.size : 0;
    const score =
      exactHits === 0
        ? 0
        : Number((0.45 * normBm25 + 0.35 * vecSim + 0.2 * coverageBonus).toFixed(4));

    return { chunk, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return {
    compatible: true,
    results: scored.filter((s) => s.score >= 0.16).slice(0, topK),
  };
}
