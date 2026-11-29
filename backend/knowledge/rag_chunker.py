"""
Heading-aware, line-preserving SOP chunker, deterministic 128d FNV-1a feature-hashed embeddings,
and hybrid BM25 + cosine retrieval (exact parity with src/domain/ragChunker.ts).
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any

LOCAL_EMBEDDING_MODEL = "waretrace-local-hash-bm25-v1"
LOCAL_EMBEDDING_DIM = 128

STOPWORDS = {
    "is", "of", "in", "to", "on", "at", "by", "an", "be", "do", "it", "or", "as",
    "if", "no", "so", "up", "we", "he", "me", "my", "us", "am", "its", "may",
    "the", "and", "for", "with", "that", "this", "from", "into", "are", "was",
    "were", "will", "shall", "must", "have", "has", "had", "not", "but", "can",
    "all", "any", "per", "via", "when", "where", "what", "how", "who", "why",
    "your", "their", "our", "about", "after", "before", "under", "over", "around",
    "should", "would", "could", "between", "during", "through", "without", "within",
}


@dataclass(frozen=True)
class ParsedChunk:
    chunk_index: int
    section_heading: str
    line_start: int
    line_end: int
    content: str
    embedding: list[float]


@dataclass(frozen=True)
class StoredChunkRecord:
    id: str
    document_id: str
    document_title: str
    filename: str
    section_heading: str
    line_start: int
    line_end: int
    content: str
    embedding: list[float]
    embedding_model: str
    embedding_dim: int


def tokenize_text(text: str) -> list[str]:
    cleaned = re.sub(r"[^a-z0-9\-_/\s]", " ", text.lower())
    return [tok for tok in re.split(r"\s+", cleaned) if len(tok) >= 2 and tok not in STOPWORDS]


def fnv1a_hash(token: str, seed: int = 2166136261) -> int:
    h = seed & 0xFFFFFFFF
    for ch in token:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def compute_local_embedding(text: str, dim: int = LOCAL_EMBEDDING_DIM) -> list[float]:
    vec = [0.0] * dim
    tokens = tokenize_text(text)

    for i, tok in enumerate(tokens):
        h1 = fnv1a_hash(tok)
        sign1 = 1.0 if (h1 & 1) == 0 else -1.0
        vec[h1 % dim] += 1.6 * sign1

        if i + 1 < len(tokens):
            bigram = f"{tok}_{tokens[i + 1]}"
            hb = fnv1a_hash(bigram, 1469598103)
            vec[hb % dim] += 1.1 * (1.0 if (hb & 1) == 0 else -1.0)

        if len(tok) >= 4:
            for c in range(len(tok) - 3 + 1):
                tri = tok[c : c + 3]
                ht = fnv1a_hash(tri, 374761393)
                vec[ht % dim] += 0.35 * (1.0 if (ht & 1) == 0 else -1.0)

    norm_sq = sum(v * v for v in vec)
    norm = math.sqrt(norm_sq)
    if norm == 0.0:
        return vec
    return [round(v / norm, 5) for v in vec]


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    return sum(x * y for x, y in zip(a, b))


def verify_index_compatibility(
    chunks: list[StoredChunkRecord] | list[dict[str, Any]],
    expected_model: str = LOCAL_EMBEDDING_MODEL,
    expected_dim: int = LOCAL_EMBEDDING_DIM,
) -> tuple[bool, str | None]:
    for c in chunks:
        model = c.embedding_model if isinstance(c, StoredChunkRecord) else c.get("embeddingModel")
        dim = c.embedding_dim if isinstance(c, StoredChunkRecord) else c.get("embeddingDim")
        if model != expected_model or dim != expected_dim:
            return (
                False,
                f"Incompatible knowledge index detected: expected {expected_model} ({expected_dim}d), "
                f"found {model} ({dim}d). Re-index required.",
            )
    return True, None


def chunk_document_text(raw_text: str, max_lines_per_chunk: int = 16) -> list[ParsedChunk]:
    normalized = raw_text.replace("\r\n", "\n").strip()
    if not normalized:
        return []

    lines = normalized.split("\n")
    sections: list[dict[str, Any]] = []
    current_heading = "Document Overview"
    current_start = 1
    current_lines: list[str] = []

    for i, line in enumerate(lines):
        line_num = i + 1
        heading_match = re.match(r"^#{1,4}\s+(.+)$", line) or re.match(r"^(\d+\.\s+[A-Z][^\n]{3,80})$", line)
        if heading_match and any(l.strip() for l in current_lines):
            sections.append(
                {
                    "heading": current_heading,
                    "lineStart": current_start,
                    "lines": current_lines,
                }
            )
            current_heading = heading_match.group(1).strip()
            current_start = line_num
            current_lines = [line]
        else:
            if heading_match and all(not l.strip() for l in current_lines):
                current_heading = heading_match.group(1).strip()
                current_start = line_num
            current_lines.append(line)

    if any(l.strip() for l in current_lines):
        sections.append(
            {
                "heading": current_heading,
                "lineStart": current_start,
                "lines": current_lines,
            }
        )

    chunks: list[ParsedChunk] = []
    chunk_index = 0
    for sec in sections:
        sec_lines: list[str] = sec["lines"]
        for offset in range(0, len(sec_lines), max_lines_per_chunk):
            slc = sec_lines[offset : offset + max_lines_per_chunk]
            content = "\n".join(slc).strip()
            if not content:
                continue
            line_start = int(sec["lineStart"]) + offset
            line_end = int(sec["lineStart"]) + offset + len(slc) - 1
            heading = str(sec["heading"])
            chunks.append(
                ParsedChunk(
                    chunk_index=chunk_index,
                    section_heading=heading,
                    line_start=line_start,
                    line_end=line_end,
                    content=content,
                    embedding=compute_local_embedding(f"{heading}\n{content}"),
                )
            )
            chunk_index += 1

    return chunks


def retrieve_relevant_chunks(
    query: str,
    corpus: list[StoredChunkRecord],
    top_k: int = 4,
) -> dict[str, Any]:
    compatible, err = verify_index_compatibility(corpus)
    if not compatible:
        return {"compatible": False, "error": err, "results": []}
    if not corpus or not query.strip():
        return {"compatible": True, "results": []}

    q_vec = compute_local_embedding(query)
    q_tokens = tokenize_text(query)
    q_token_set = set(q_tokens)

    df: dict[str, int] = {}
    doc_tokens_list: list[list[str]] = []
    for c in corpus:
        toks = tokenize_text(f"{c.document_title} {c.section_heading} {c.content}")
        doc_tokens_list.append(toks)
        for u in set(toks):
            df[u] = df.get(u, 0) + 1

    avg_len = sum(len(t) for t in doc_tokens_list) / max(1, len(doc_tokens_list))
    n_docs = len(corpus)
    k1 = 1.2
    b = 0.75

    scored: list[dict[str, Any]] = []
    for idx, chunk in enumerate(corpus):
        doc_toks = doc_tokens_list[idx]
        tf: dict[str, int] = {}
        for t in doc_toks:
            tf[t] = tf.get(t, 0) + 1

        bm25 = 0.0
        exact_hits = 0
        for qt in q_token_set:
            freq = tf.get(qt, 0)
            if freq > 0:
                exact_hits += 1
                doc_freq = df.get(qt, 0)
                idf = math.log(1.0 + (n_docs - doc_freq + 0.5) / (doc_freq + 0.5))
                bm25 += (idf * (freq * (k1 + 1.0))) / (
                    freq + k1 * (1.0 - b + (b * len(doc_toks)) / avg_len)
                )

        vec_sim = max(0.0, cosine_similarity(q_vec, chunk.embedding))
        norm_bm25 = bm25 / (bm25 + 2.5)
        coverage_bonus = (exact_hits / len(q_token_set)) if q_token_set else 0.0
        score = (
            0.0
            if exact_hits == 0
            else round(0.45 * norm_bm25 + 0.35 * vec_sim + 0.2 * coverage_bonus, 4)
        )
        scored.append({"chunk": chunk, "score": score})

    scored.sort(key=lambda item: item["score"], reverse=True)
    filtered = [s for s in scored if s["score"] >= 0.16][:top_k]
    return {"compatible": True, "results": filtered}
