import React, { useEffect, useState } from 'react';
import { BookOpen, FileText, RefreshCw, Search, Upload } from 'lucide-react';
import type { KnowledgeDocument, KnowledgeQueryResult } from '../domain/types';
import { PageGuideStrip } from '../components/PageGuideStrip';
import { api } from '../lib/apiClient';

export const KnowledgeView: React.FC = () => {
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [providerInfo, setProviderInfo] = useState<{
    configured: boolean;
    model: string;
    embeddingModel: string;
    embeddingDim: number;
  } | null>(null);

  const [question, setQuestion] = useState(
    'What steps are required when an audit detects a shortage of 2 servo drives in a storage bin?',
  );
  const [queryResult, setQueryResult] = useState<KnowledgeQueryResult | null>(null);
  const [queryBusy, setQueryBusy] = useState(false);

  // Document ingestion form
  const [title, setTitle] = useState('');
  const [filename, setFilename] = useState('');
  const [category, setCategory] = useState('Warehouse SOP');
  const [docContent, setDocContent] = useState('');
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const loadDocs = async () => {
    try {
      const res = await api.listKnowledgeDocuments();
      setDocuments(res.documents);
      setProviderInfo({
        configured: res.provider.configured,
        model: res.provider.model,
        embeddingModel: res.embeddingModel,
        embeddingDim: res.embeddingDim,
      });
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    loadDocs();
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFilename(file.name);
    if (!title) setTitle(file.name.replace(/\.[^.]+$/, ''));

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDocContent(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadErr(null);
    setUploadMsg(null);
    const fname = filename.trim() || `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'custom-sop'}.md`;
    if (!docContent.trim()) {
      setUploadErr('Provide SOP text or select a .md / .txt file before indexing.');
      return;
    }
    setUploading(true);
    try {
      const doc = await api.uploadKnowledgeDocument({
        title: title.trim() || fname,
        filename: fname,
        category,
        mimeType: fname.endsWith('.txt') ? 'text/plain' : 'text/markdown',
        content: docContent,
      });
      setUploadMsg(`Indexed "${doc.title}" into ${doc.chunkCount} searchable chunks (${doc.embeddingModel}).`);
      setTitle('');
      setFilename('');
      setDocContent('');
      await loadDocs();
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : 'Document ingestion failed.');
      await loadDocs();
    } finally {
      setUploading(false);
    }
  };

  const handleReindex = async (docId: string) => {
    setUploadErr(null);
    try {
      const doc = await api.reindexKnowledgeDocument(docId);
      setUploadMsg(`Re-indexed "${doc.title}" (${doc.chunkCount} chunks).`);
      await loadDocs();
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : 'Re-index failed.');
    }
  };

  const handleQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setQueryBusy(true);
    setUploadErr(null);
    try {
      const res = await api.queryKnowledge(question.trim());
      setQueryResult(res);
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : 'Knowledge search failed.');
    } finally {
      setQueryBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-4 border-b border-[#233044]">
        <div>
          <h1 className="text-xl font-semibold text-white">Knowledge Intelligence (RAG)</h1>
          <p className="text-sm text-slate-400">
            Isolated SOP index with verbatim line citations. Strictly reference-only; never modifies stock.
          </p>
        </div>
        {providerInfo && (
          <div className="text-xs font-mono bg-[#111824] border border-[#233044] rounded-md px-3 py-2 text-slate-300 shrink-0">
            <div>
              Synthesis:{' '}
              <span className={providerInfo.configured ? 'text-teal-400' : 'text-amber-400'}>
                {providerInfo.configured ? `GEMINI (${providerInfo.model})` : 'OFFLINE_RETRIEVAL'}
              </span>
            </div>
            <div className="text-slate-500">
              Index: {providerInfo.embeddingModel} ({providerInfo.embeddingDim}d)
            </div>
          </div>
        )}
      </div>

      <PageGuideStrip
        pageTitle="SOP Knowledge & SAP DMS"
        summary="Ask warehouse policy questions with line-level proof, or ingest your organization's SAP DMS / Confluence SOP files."
        sapEndpoint="SAP DMS · API_CV_ATTACHMENT_SRV"
        steps={[
          {
            label: 'Query existing warehouse SOPs',
            detail: 'Click a preset question or type your own to retrieve exact line-range citations.',
          },
          {
            label: 'Upload custom site procedures',
            detail: 'Drop in .md or .txt SOP documents on the right to hash-deduplicate, chunk, and index immediately.',
          },
          {
            label: 'Link citations to SAP approvals',
            detail: 'Findings pull these exact SOP passages inside the Supervisor Review Drawer before SAP posting.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'knowledge_documents',
            sapObject: 'SAP DMS / DRAW',
            direction: 'Inbound → WT',
            notes: 'Mirrors controlled warehouse SOP revisions with SHA-256 hash verification',
          },
          {
            waretraceField: 'SOP Citations',
            sapObject: 'QM01 / PI Review Note',
            direction: 'Outbound → SAP',
            notes: 'Attaches document ID and line range to supervisor approval text',
          },
        ]}
        sapSamplePayload={{
          DocumentInfoRecord: 'SOP-INV-01',
          ContentHashVerified: true,
          ReadOnlyToInventory: true,
          CitationMode: 'LINE_PROVENANCE',
        }}
      />

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left 2 cols: Grounded Q&A */}
        <div className="xl:col-span-2 space-y-5">
          <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Search className="w-4 h-4 text-teal-400" />
              Ask Grounded Warehouse Procedure Question
            </h2>
            <form onSubmit={handleQuery} className="space-y-3">
              <label htmlFor="rag-question" className="sr-only">
                Warehouse SOP Question
              </label>
              <textarea
                id="rag-question"
                rows={2}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask about shortage verification, quarantine holds, AMR observation provenance, or fragile repackaging..."
                className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-sm text-white placeholder:text-slate-500"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {[
                    'How should a shortage finding be investigated?',
                    'When must goods be moved to quarantine?',
                    'What constraints apply to fragile repackaging?',
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setQuestion(preset)}
                      className="px-2.5 py-1 rounded bg-[#0B111A] border border-[#233044] hover:border-teal-500/50 text-slate-300 cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <button
                  type="submit"
                  disabled={queryBusy}
                  className="px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  {queryBusy ? 'Retrieving...' : 'Query SOP Index'}
                </button>
              </div>
            </form>

            {queryResult && (
              <div className="pt-4 border-t border-[#1E2A3B] space-y-4">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className={queryResult.mode === 'GEMINI_GROUNDED' ? 'text-teal-400' : 'text-amber-400'}>
                    {queryResult.mode} {queryResult.modelUsed ? `· ${queryResult.modelUsed}` : '· Local Hybrid Index'}
                  </span>
                  <span className="text-slate-400">
                    {queryResult.insufficientEvidence
                      ? 'Insufficient evidence'
                      : `${queryResult.citations.length} verified citation(s)`}
                  </span>
                </div>

                <div className="rounded-md bg-[#0B111A] border border-[#233044] p-4 space-y-3">
                  <p className="text-sm text-slate-100 leading-relaxed">{queryResult.answer}</p>

                  {queryResult.retrievedGuidance.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold text-teal-400 mb-1">Retrieved Procedural Guidance</div>
                      <ul className="list-disc list-inside space-y-1 text-xs text-slate-300">
                        {queryResult.retrievedGuidance.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="text-xs text-slate-400 pt-2 border-t border-[#1E2A3B]">
                    <span className="font-semibold text-slate-200">Human Control Boundary: </span>
                    {queryResult.humanDecisionNote}
                  </div>
                </div>

                {queryResult.citations.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-300">Verbatim Source Citations</h3>
                    {queryResult.citations.map((c) => (
                      <div key={c.chunkId} className="rounded border border-[#233044] bg-[#0B111A] p-3 text-xs">
                        <div className="flex items-center justify-between gap-2 font-medium text-slate-200">
                          <span className="flex items-center gap-1.5">
                            <FileText className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                            {c.documentTitle}
                          </span>
                          <span className="font-mono text-slate-400 whitespace-nowrap">
                            Lines {c.lineStart}–{c.lineEnd} · Score {c.score.toFixed(2)}
                          </span>
                        </div>
                        <div className="text-slate-500 mt-0.5">{c.filename} · {c.sectionHeading}</div>
                        <pre className="mt-2 text-[11px] text-slate-300 whitespace-pre-wrap font-sans leading-relaxed">
                          {c.excerpt}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Indexed Documents Registry */}
          <section className="rounded-lg border border-[#233044] bg-[#111824] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#233044] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Indexed SOP Corpus ({documents.length})</h2>
              <span className="text-xs font-mono text-slate-400">Isolated Knowledge Tables</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#1E2A3B] text-slate-400">
                    <th className="py-2.5 px-4 font-medium">Document</th>
                    <th className="py-2.5 px-3 font-medium">Category</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">Chunks</th>
                    <th className="py-2.5 px-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2A3B]">
                  {documents.map((d) => (
                    <tr key={d.id}>
                      <td className="py-2.5 px-4">
                        <div className="text-slate-100 font-medium">{d.title}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {d.filename} · {(d.sizeBytes / 1024).toFixed(1)} KB
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300">{d.category}</td>
                      <td className="py-2.5 px-3 font-mono">
                        <span
                          className={
                            d.status === 'INDEXED'
                              ? 'text-emerald-400'
                              : d.status === 'FAILED'
                              ? 'text-red-400'
                              : 'text-amber-400'
                          }
                        >
                          {d.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">{d.chunkCount}</td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleReindex(d.id)}
                          className="px-2.5 py-1 rounded bg-[#1A2332] hover:bg-[#233044] border border-[#2D3E56] text-slate-300 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3 shrink-0" />
                          Re-index
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* Right col: Document Ingestion Pipeline */}
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Upload className="w-4 h-4 text-teal-400" />
            Ingest & Index SOP Document
          </h2>
          <p className="text-xs text-slate-400">
            Pipeline: Upload → Validate (.md/.txt/.pdf, ≤ 2 MB) → Hash Deduplicate → Heading Chunk → Local Embed (128d) → Index.
          </p>
          <form onSubmit={handleIngest} className="space-y-3 text-xs">
            <div>
              <label htmlFor="kb-file" className="block text-slate-400 mb-1">Load Local SOP File (.md / .txt)</label>
              <input
                id="kb-file"
                type="file"
                accept=".md,.txt,.pdf"
                onChange={handleFileChange}
                className="w-full text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:bg-[#1A2332] file:text-slate-200 hover:file:bg-[#233044]"
              />
            </div>
            <div>
              <label htmlFor="kb-title" className="block text-slate-400 mb-1">Document Title</label>
              <input
                id="kb-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. SOP-SAF-09 Cold-Chain Handling"
                className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="kb-filename" className="block text-slate-400 mb-1">Filename</label>
                <input
                  id="kb-filename"
                  type="text"
                  value={filename}
                  onChange={(e) => setFilename(e.target.value)}
                  placeholder="sop-saf-09.md"
                  className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="kb-cat" className="block text-slate-400 mb-1">Category</label>
                <select
                  id="kb-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 text-white"
                >
                  <option value="Inventory Investigation">Inventory Investigation</option>
                  <option value="Quality Inspection">Quality Inspection</option>
                  <option value="Safety Instructions">Safety Instructions</option>
                  <option value="Robotics & AMR">Robotics & AMR</option>
                  <option value="Storage & Optimization">Storage & Optimization</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="kb-content" className="block text-slate-400 mb-1">Document Markdown / Text Content</label>
              <textarea
                id="kb-content"
                rows={7}
                value={docContent}
                onChange={(e) => setDocContent(e.target.value)}
                placeholder="# SOP Title&#10;## 1. Procedure&#10;Enter warehouse operating rules..."
                className="w-full rounded bg-[#0B111A] border border-[#233044] p-2.5 font-mono text-[11px] text-slate-200"
              />
            </div>

            {uploadErr && <div className="p-2.5 rounded bg-red-950/60 border border-red-800/70 text-red-200">{uploadErr}</div>}
            {uploadMsg && <div className="p-2.5 rounded bg-emerald-950/50 border border-emerald-800/60 text-emerald-200">{uploadMsg}</div>}

            <button
              type="submit"
              disabled={uploading}
              className="w-full py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white font-medium cursor-pointer"
            >
              {uploading ? 'Indexing...' : 'Validate & Index Document'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
};
