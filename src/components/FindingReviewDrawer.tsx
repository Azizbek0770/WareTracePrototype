import React, { useState } from 'react';
import { BookOpen, CheckCircle2, FileText, ShieldAlert, X } from 'lucide-react';
import type {
  AuditFinding,
  KnowledgeQueryResult,
  ResolutionAction,
  UserRole,
} from '../domain/types';
import { api } from '../lib/apiClient';

interface FindingReviewDrawerProps {
  finding: AuditFinding | null;
  activeRole: UserRole;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

const REVIEW_ACTIONS: Array<{ value: ResolutionAction; label: string; supervisorOnly?: boolean }> = [
  { value: 'ACKNOWLEDGE', label: 'Acknowledge & Begin Review' },
  { value: 'ASSIGN_INVESTIGATOR', label: 'Assign Investigator' },
  { value: 'REQUEST_RECOUNT', label: 'Request Physical Recount' },
  { value: 'ESCALATE_SUPERVISOR', label: 'Escalate to Supervisor' },
  { value: 'APPROVE_ADJUSTMENT_PROPOSAL', label: 'Approve Adjustment Proposal (Supervisor)', supervisorOnly: true },
  { value: 'MARK_RESOLVED', label: 'Mark Resolved — Supervised Decision (Supervisor)', supervisorOnly: true },
  { value: 'DISMISS_FALSE_POSITIVE', label: 'Dismiss as False Positive (Supervisor)', supervisorOnly: true },
];

export const FindingReviewDrawer: React.FC<FindingReviewDrawerProps> = ({
  finding,
  activeRole,
  onClose,
  onUpdated,
}) => {
  const [action, setAction] = useState<ResolutionAction>('ACKNOWLEDGE');
  const [notes, setNotes] = useState('');
  const [assignedTo, setAssignedTo] = useState('Marcus Chen');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [ragLoading, setRagLoading] = useState(false);
  const [ragResult, setRagResult] = useState<KnowledgeQueryResult | null>(null);
  const [ragError, setRagError] = useState<string | null>(null);

  const [adjReason, setAdjReason] = useState('');
  const [adjBusy, setAdjBusy] = useState(false);
  const [adjMsg, setAdjMsg] = useState<string | null>(null);
  const [adjErr, setAdjErr] = useState<string | null>(null);

  if (!finding) return null;

  const isClosed = finding.state === 'RESOLVED' || finding.state === 'DISMISSED';

  const handleExplainProcedure = async () => {
    setRagLoading(true);
    setRagError(null);
    try {
      const res = await api.explainFinding(finding.id, finding.warehouseId);
      setRagResult(res);
    } catch (err) {
      setRagError(err instanceof Error ? err.message : 'Unable to retrieve investigation procedure.');
    } finally {
      setRagLoading(false);
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (notes.trim().length < 3) {
      setError('Enter investigation or resolution notes (minimum 3 characters).');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.submitFindingReview(finding.id, {
        action,
        notes: notes.trim(),
        assignedTo: action === 'ASSIGN_INVESTIGATOR' ? assignedTo : undefined,
        expectedCurrentState: finding.state,
      });
      setSuccessMsg(`Recorded ${action} (${res.previousState} → ${res.newState}). Expected stock unchanged.`);
      setNotes('');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit supervisor review.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAuthorizedAdjustment = async () => {
    setAdjErr(null);
    setAdjMsg(null);
    if (adjReason.trim().length < 5) {
      setAdjErr('Enter an explicit authorization reason (minimum 5 characters).');
      return;
    }
    setAdjBusy(true);
    try {
      const res = await api.authorizedAdjustment(finding.id, adjReason.trim());
      setAdjMsg(
        `Authorized stock adjustment applied: ${res.previousQuantity} → ${res.newQuantity} (rev.${res.newRevision}).`,
      );
      setAdjReason('');
      await onUpdated();
    } catch (err) {
      setAdjErr(err instanceof Error ? err.message : 'Authorized adjustment failed.');
    } finally {
      setAdjBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label={`Review Finding ${finding.binCode} ${finding.skuCode}`}
      className="fixed inset-0 z-50 flex justify-end bg-black/60"
    >
      <div className="w-full max-w-2xl h-full bg-[#111824] border-l border-[#233044] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#233044]">
          <div>
            <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
              <span>{finding.warehouseCode}</span>
              <span>·</span>
              <span>{finding.auditCode}</span>
              <span>·</span>
              <span className={finding.origin === 'SIMULATED' ? 'text-amber-400' : 'text-teal-400'}>
                {finding.origin}
              </span>
              <span>·</span>
              <span>{finding.ruleId}</span>
            </div>
            <h2 className="text-lg font-semibold text-white mt-0.5">
              {finding.findingType} — Bin {finding.binCode} · {finding.skuCode}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close review drawer"
            className="p-2 rounded text-slate-400 hover:text-white hover:bg-[#1A2332] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Confirmed Operational Evidence */}
          <section className="rounded-lg border border-[#233044] bg-[#0B111A] p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-100">Confirmed Operational Evidence</h3>
              <span className="text-xs font-mono text-slate-400">State: {finding.state}</span>
            </div>
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div>
                <div className="text-xs text-slate-400">Expected Baseline</div>
                <div className="font-mono text-xl font-semibold text-white tabular-nums mt-0.5">
                  {finding.expectedQuantity}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-400">Observed ({finding.source})</div>
                <div className="font-mono text-xl font-semibold text-slate-100 tabular-nums mt-0.5">
                  {finding.observedQuantity ?? '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-400">Deterministic Variance</div>
                <div
                  className={`font-mono text-xl font-semibold tabular-nums mt-0.5 ${
                    (finding.discrepancy ?? 0) < 0
                      ? 'text-red-400'
                      : (finding.discrepancy ?? 0) > 0
                      ? 'text-amber-400'
                      : 'text-slate-300'
                  }`}
                >
                  {finding.discrepancy === null
                    ? 'N/A'
                    : finding.discrepancy > 0
                    ? `+${finding.discrepancy}`
                    : finding.discrepancy}
                </div>
              </div>
            </div>
            <div className="mt-4 pt-3 border-t border-[#1E2A3B] grid grid-cols-2 gap-2 text-xs text-slate-400">
              <div>SKU: <span className="text-slate-200">{finding.skuName}</span></div>
              <div>Device / Actor: <span className="font-mono text-slate-200">{finding.deviceId ?? 'Manual'}</span></div>
              <div>Event ID: <span className="font-mono text-slate-200">{finding.observationEventId ?? 'System Coverage'}</span></div>
              <div>Detected: <span className="font-mono text-slate-200">{new Date(finding.detectedAt).toLocaleString()}</span></div>
              {finding.supportingTransactionIds.length > 0 && (
                <div className="col-span-2">
                  Supporting Ledger Tx: <span className="font-mono text-teal-400">{finding.supportingTransactionIds.join(', ')}</span>
                </div>
              )}
            </div>
            <p className="mt-3 text-xs text-amber-300/90">
              Control invariant: Expected inventory for {finding.binCode} remains unchanged at {finding.expectedQuantity} units. An observation never rewrites expected stock.
            </p>
          </section>

          {/* Deterministic Suggested Checks */}
          <section>
            <h3 className="text-sm font-semibold text-slate-100 mb-2">Deterministic Verification Steps</h3>
            <ol className="space-y-1.5 text-sm text-slate-300 list-decimal list-inside">
              {finding.suggestedSteps.map((step, i) => (
                <li key={i} className="leading-relaxed">{step}</li>
              ))}
            </ol>
          </section>

          {/* Grounded RAG Knowledge Assistance */}
          <section className="rounded-lg border border-[#233044] bg-[#0B111A] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Procedural Knowledge Assistance (RAG)</h3>
                <p className="text-xs text-slate-400">
                  Retrieves indexed warehouse SOPs with verbatim line citations. Does not prove root cause.
                </p>
              </div>
              <button
                type="button"
                onClick={handleExplainProcedure}
                disabled={ragLoading}
                className="px-3.5 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                {ragLoading ? 'Retrieving SOPs...' : 'Explain Investigation Procedure'}
              </button>
            </div>

            {ragError && (
              <div className="p-3 rounded bg-red-950/50 border border-red-800/60 text-xs text-red-200">
                {ragError} (Audit workflow remains unblocked.)
              </div>
            )}

            {ragResult && (
              <div className="space-y-3 pt-2 border-t border-[#1E2A3B]">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-teal-400">
                    Mode: {ragResult.mode} {ragResult.modelUsed ? `(${ragResult.modelUsed})` : '(Local Vector + BM25)'}
                  </span>
                  <span className="text-slate-400">{ragResult.citations.length} cited SOP section(s)</span>
                </div>

                <p className="text-sm text-slate-200 leading-relaxed">{ragResult.answer}</p>

                {ragResult.retrievedGuidance.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-teal-400 mb-1">Retrieved Procedural Guidance</div>
                    <ul className="space-y-1 text-xs text-slate-300 list-disc list-inside">
                      {ragResult.retrievedGuidance.map((g, i) => (
                        <li key={i}>{g}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {ragResult.hypotheses.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-amber-400 mb-1">Hypotheses Requiring Physical Verification</div>
                    <ul className="space-y-1 text-xs text-slate-300 list-disc list-inside">
                      {ragResult.hypotheses.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="text-xs text-slate-400">
                  <span className="font-semibold text-slate-200">Human Decision Boundary: </span>
                  {ragResult.humanDecisionNote}
                </div>

                {ragResult.citations.length > 0 && (
                  <div className="space-y-2 pt-2">
                    <div className="text-xs font-semibold text-slate-300">Source Citations</div>
                    {ragResult.citations.map((cit) => (
                      <div key={cit.chunkId} className="rounded border border-[#233044] bg-[#111824] p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2 text-slate-200 font-medium">
                          <span className="flex items-center gap-1.5">
                            <FileText className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                            {cit.documentTitle}
                          </span>
                          <span className="font-mono text-slate-400 whitespace-nowrap">
                            L{cit.lineStart}–L{cit.lineEnd} · score {cit.score.toFixed(2)}
                          </span>
                        </div>
                        <div className="text-slate-400 mt-0.5">{cit.filename} · {cit.sectionHeading}</div>
                        <pre className="mt-1.5 text-[11px] text-slate-300 whitespace-pre-wrap font-sans leading-relaxed">
                          {cit.excerpt}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Supervisor Review Form */}
          <section className="rounded-lg border border-[#233044] bg-[#0B111A] p-4">
            <h3 className="text-sm font-semibold text-slate-100 mb-3">Record Supervisor Review Decision</h3>
            {isClosed ? (
              <div className="flex items-center gap-2 text-sm text-emerald-400">
                <CheckCircle2 className="w-4 h-4" />
                This finding is closed in state {finding.state}. Decision history below is append-only.
              </div>
            ) : (
              <form onSubmit={handleSubmitReview} className="space-y-3">
                <div>
                  <label htmlFor="review-action" className="block text-xs text-slate-400 mb-1">
                    Review Action (Current Role: {activeRole})
                  </label>
                  <select
                    id="review-action"
                    value={action}
                    onChange={(e) => setAction(e.target.value as ResolutionAction)}
                    className="w-full rounded-md bg-[#111824] border border-[#233044] px-3 py-2 text-sm text-white"
                  >
                    {REVIEW_ACTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {action === 'ASSIGN_INVESTIGATOR' && (
                  <div>
                    <label htmlFor="review-assignee" className="block text-xs text-slate-400 mb-1">
                      Assign To Operator
                    </label>
                    <input
                      id="review-assignee"
                      type="text"
                      value={assignedTo}
                      onChange={(e) => setAssignedTo(e.target.value)}
                      className="w-full rounded-md bg-[#111824] border border-[#233044] px-3 py-2 text-sm text-white"
                    />
                  </div>
                )}

                <div>
                  <label htmlFor="review-notes" className="block text-xs text-slate-400 mb-1">
                    Investigation & Decision Notes
                  </label>
                  <textarea
                    id="review-notes"
                    rows={3}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Document physical recount verification, adjacent bay checks, or resolution rationale..."
                    className="w-full rounded-md bg-[#111824] border border-[#233044] px-3 py-2 text-sm text-white placeholder:text-slate-500"
                  />
                </div>

                {error && (
                  <div className="flex items-start gap-2 p-2.5 rounded bg-red-950/60 border border-red-800/70 text-xs text-red-200">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}
                {successMsg && (
                  <div className="p-2.5 rounded bg-emerald-950/50 border border-emerald-800/60 text-xs text-emerald-200">
                    {successMsg}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                  >
                    {submitting ? 'Recording...' : 'Record Review Action'}
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* Optional Explicit Supervisor-Authorized Stock Adjustment (LIVE findings only) */}
          {finding.origin === 'LIVE' && finding.observedQuantity !== null && (
            <section className="rounded-lg border border-amber-700/40 bg-[#0B111A] p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-amber-300">
                  Explicit Authorized Inventory Adjustment
                </h3>
                <span className="text-[11px] font-mono text-slate-400">
                  SUPERVISOR / ADMIN ONLY
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Separate transactional ledger write updating expected baseline from {finding.expectedQuantity} to observed {finding.observedQuantity}.
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="Authorization reason (e.g. Physical recount verified by shift lead)..."
                  className="flex-1 rounded-md bg-[#111824] border border-[#233044] px-3 py-1.5 text-xs text-white placeholder:text-slate-500"
                />
                <button
                  type="button"
                  disabled={adjBusy || activeRole === 'OPERATOR'}
                  onClick={handleAuthorizedAdjustment}
                  className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-slate-950 font-semibold text-xs whitespace-nowrap cursor-pointer"
                >
                  {adjBusy ? 'Posting...' : 'Post Adjustment'}
                </button>
              </div>
              {adjErr && <div className="text-xs text-red-300">{adjErr}</div>}
              {adjMsg && <div className="text-xs text-emerald-300">{adjMsg}</div>}
            </section>
          )}

          {/* Append-only Decision History */}
          <section>
            <h3 className="text-sm font-semibold text-slate-100 mb-2">
              Append-Only Decision History ({finding.reviews.length})
            </h3>
            {finding.reviews.length === 0 ? (
              <p className="text-xs text-slate-400">No review actions recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {finding.reviews.map((rev) => (
                  <div
                    key={rev.id}
                    className="rounded-md border border-[#233044] bg-[#0B111A] p-3 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between text-slate-300">
                      <span className="font-mono font-semibold text-teal-400">{rev.action}</span>
                      <span className="font-mono text-slate-500">{new Date(rev.createdAt).toLocaleString()}</span>
                    </div>
                    <div className="text-slate-400">
                      {rev.actor} ({rev.actorRole}) · {rev.previousState} → <span className="text-slate-200">{rev.newState}</span>
                    </div>
                    <p className="text-slate-200 leading-relaxed">{rev.notes}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
