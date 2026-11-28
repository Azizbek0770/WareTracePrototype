import React, { useEffect, useState } from 'react';
import { Play, Plus, RefreshCw, Upload } from 'lucide-react';
import type {
  AuditFinding,
  AuditSnapshot,
  DataOrigin,
  ObservationSource,
  StockObservation,
  WarehouseDetailBundle,
} from '../domain/types';
import { PageGuideStrip } from '../components/PageGuideStrip';
import { api } from '../lib/apiClient';

interface AuditCenterViewProps {
  bundle: WarehouseDetailBundle;
  onRefresh: () => Promise<void>;
  onSelectFinding: (finding: AuditFinding) => void;
}

export const AuditCenterView: React.FC<AuditCenterViewProps> = ({
  bundle,
  onRefresh,
  onSelectFinding,
}) => {
  const [selectedAuditId, setSelectedAuditId] = useState<string>(bundle.audits[0]?.id ?? '');
  const [auditDetail, setAuditDetail] = useState<{
    snapshots: AuditSnapshot[];
    observations: StockObservation[];
  } | null>(null);

  // Create audit form
  const [newMode, setNewMode] = useState<DataOrigin>('SIMULATED');
  const [newScopeBinId, setNewScopeBinId] = useState<string>('ALL');
  const [newNotes, setNewNotes] = useState('Targeted cycle count verification');

  // Manual observation form
  const [obsBinId, setObsBinId] = useState<string>(bundle.bins[0]?.id ?? '');
  const [obsSkuId, setObsSkuId] = useState<string>(bundle.skus[0]?.id ?? '');
  const [obsQty, setObsQty] = useState<number>(6);
  const [obsSource, setObsSource] = useState<ObservationSource>('MANUAL_COUNT');
  const [obsHu, setObsHu] = useState<string>('');

  // CSV Import
  const [csvText, setCsvText] = useState('bin_code,sku_code,observed_quantity,handling_unit_code\nA-01,SKU-001,6,HU-RIX-1001');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!selectedAuditId && bundle.audits[0]) {
      setSelectedAuditId(bundle.audits[0].id);
    }
  }, [bundle.audits, selectedAuditId]);

  const loadAuditDetail = async (id: string) => {
    if (!id) return;
    try {
      const detail = await api.getAuditDetail(id);
      setAuditDetail({ snapshots: detail.snapshots, observations: detail.observations });
    } catch {
      setAuditDetail(null);
    }
  };

  useEffect(() => {
    if (selectedAuditId) loadAuditDetail(selectedAuditId);
  }, [selectedAuditId, bundle.audits]);

  const handleCreateAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const created = await api.createAudit({
        warehouseId: bundle.warehouse.id,
        mode: newMode,
        scopeBinIds: newScopeBinId === 'ALL' ? [] : [newScopeBinId],
        notes: newNotes,
      });
      setStatusMsg(`Created ${created.code} (${created.mode}) freezing ${created.snapshotCount} baseline snapshot(s).`);
      setSelectedAuditId(created.id);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create audit.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordObservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAuditId) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const eventId = `obs-${obsSource.toLowerCase()}-${Date.now()}`;
      const res = await api.submitObservationEvent(selectedAuditId, {
        source: obsSource,
        event_id: eventId,
        device_id: obsSource === 'HANDHELD_SCANNER' ? 'HH-RIX-01' : null,
        bin_id: obsBinId,
        sku_id: obsSkuId,
        observed_quantity: Number(obsQty),
        handling_unit_code: obsHu.trim() || null,
      });
      setStatusMsg(
        `Recorded ${res.source} observation for ${res.binCode}/${res.skuCode}: observed ${res.observedQuantity}. Expected stock untouched.`,
      );
      await loadAuditDetail(selectedAuditId);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to record observation.');
    } finally {
      setBusy(false);
    }
  };

  const handleCsvImport = async () => {
    if (!selectedAuditId) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const res = await api.importAuditCsv(selectedAuditId, csvText);
      setStatusMsg(
        `Imported ${res.importedCount} CSV observation(s).${res.errors.length > 0 ? ` Rejected: ${res.errors.join(' ')}` : ''}`,
      );
      await loadAuditDetail(selectedAuditId);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'CSV import failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunCompare = async () => {
    if (!selectedAuditId) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const res = await api.compareAudit(selectedAuditId);
      setStatusMsg(
        `Deterministic reconciliation completed in ${res.reconciliationMs}ms: ${res.shortageCount} shortage(s), ${res.excessCount} excess(es), ${res.matchCount} match(es). Expected stock unchanged.`,
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Comparison failed.');
    } finally {
      setBusy(false);
    }
  };

  const activeAudit = bundle.audits.find((a) => a.id === selectedAuditId) ?? null;
  const activeFindings = bundle.findings.filter((f) => f.auditId === selectedAuditId);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-[#233044]">
        <div>
          <h1 className="text-xl font-semibold text-white">Inventory Audit Center</h1>
          <p className="text-sm text-slate-400">
            Freeze baseline snapshots, ingest manual/CSV/AMR counts, and reconcile variances deterministically.
          </p>
        </div>
        {activeAudit && (
          <button
            type="button"
            onClick={handleRunCompare}
            disabled={busy}
            className="px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-sm font-medium flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Play className="w-4 h-4" />
            Run Reconciliation ({activeAudit.code})
          </button>
        )}
      </div>

      <PageGuideStrip
        pageTitle="Inventory Audit & Reconciliation"
        summary="Create an audit session to freeze expected stock, submit physical/AMR observations, and reconcile discrepancies for SAP EWM Difference Analyzer."
        sapEndpoint="OData · API_PHYSICAL_INVENTORY_DOC"
        steps={[
          {
            label: 'Freeze expected baseline',
            detail: 'Start a LIVE or SIMULATED session to snapshot current bin stock without locking floor operations.',
          },
          {
            label: 'Submit observations (Manual, CSV, or AMR)',
            detail: 'Ingest physical counts with idempotent event_id deduplication; expected inventory is never auto-mutated.',
          },
          {
            label: 'Reconcile & review findings',
            detail: 'Run deterministic comparison to classify MISSING/EXCESS variances and route to Supervisor sign-off.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'audit_sessions',
            sapObject: 'API_PHYSICAL_INVENTORY_DOC',
            direction: 'Bi-Directional',
            notes: 'Maps audit session code and bin scope to SAP PI Document header',
          },
          {
            waretraceField: 'stock_observations',
            sapObject: '/SCWM/PI_COUNT',
            direction: 'Outbound → SAP',
            notes: 'Transfers verified count quantities with source (MANUAL/HANDHELD/AMR)',
          },
          {
            waretraceField: 'Supervisor Review',
            sapObject: '/SCWM/DIFF_ANALYZER',
            direction: 'Outbound → SAP',
            notes: 'Only supervisor-approved resolutions post stock difference write-offs',
          },
        ]}
        sapSamplePayload={{
          PhysicalInventoryDocument: activeAudit?.code ?? 'AUD-RIX-001',
          Warehouse: bundle.warehouse.code,
          AutoPostStockDifference: false,
          RequiresSupervisorApproval: true,
        }}
      />

      {errorMsg && (
        <div className="p-3 rounded-md bg-red-950/60 border border-red-800/70 text-xs text-red-200">{errorMsg}</div>
      )}
      {statusMsg && (
        <div className="p-3 rounded-md bg-teal-950/50 border border-teal-700/60 text-xs text-teal-200">{statusMsg}</div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Column 1: Create & Select Sessions */}
        <div className="space-y-6">
          <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-3">
            <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-teal-400" />
              Start New Audit Session
            </h2>
            <form onSubmit={handleCreateAudit} className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="audit-mode" className="block text-xs text-slate-400 mb-1">Mode</label>
                  <select
                    id="audit-mode"
                    value={newMode}
                    onChange={(e) => setNewMode(e.target.value as DataOrigin)}
                    className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="SIMULATED">SIMULATED</option>
                    <option value="LIVE">LIVE</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="audit-scope" className="block text-xs text-slate-400 mb-1">Bin Scope</label>
                  <select
                    id="audit-scope"
                    value={newScopeBinId}
                    onChange={(e) => setNewScopeBinId(e.target.value)}
                    className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 text-xs font-mono text-white"
                  >
                    <option value="ALL">All Occupied Bins</option>
                    {bundle.bins.map((b) => (
                      <option key={b.id} value={b.id}>
                        Bin {b.code} ({b.zoneCode})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="audit-notes" className="block text-xs text-slate-400 mb-1">Session Notes</label>
                <input
                  id="audit-notes"
                  type="text"
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2 rounded bg-[#1A2332] hover:bg-teal-600 border border-[#2D3E56] text-xs font-medium text-white cursor-pointer"
              >
                Create Session & Freeze Baseline
              </button>
            </form>
          </section>

          <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Audit Sessions ({bundle.audits.length})</h2>
              <button
                type="button"
                onClick={() => onRefresh()}
                aria-label="Refresh audit sessions"
                className="p-1 rounded hover:bg-[#1A2332] text-slate-400 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-2 max-h-[360px] overflow-y-auto">
              {bundle.audits.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setSelectedAuditId(a.id)}
                  className={`w-full text-left rounded border p-3 text-xs cursor-pointer transition-colors ${
                    a.id === selectedAuditId
                      ? 'bg-[#1A2638] border-teal-500/60'
                      : 'bg-[#0B111A] border-[#1E2A3B] hover:border-[#2D3E56]'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono">
                    <span className="font-semibold text-white">{a.code}</span>
                    <span className={a.mode === 'SIMULATED' ? 'text-amber-400' : 'text-teal-400'}>
                      {a.mode} · {a.status}
                    </span>
                  </div>
                  <div className="text-slate-400 mt-1">
                    {a.snapshotCount} snapshots · {a.observationCount} obs · {a.findingCount} findings
                  </div>
                </button>
              ))}
            </div>
          </section>
        </div>

        {/* Columns 2 & 3: Active Audit Observations, CSV Import & Findings */}
        <div className="xl:col-span-2 space-y-6">
          {activeAudit ? (
            <>
              {/* Record Observation + CSV Batch */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-3">
                  <h2 className="text-sm font-semibold text-white">Record Observation Event</h2>
                  <form onSubmit={handleRecordObservation} className="space-y-2.5 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="obs-bin" className="block text-slate-400 mb-1">Bin</label>
                        <select
                          id="obs-bin"
                          value={obsBinId}
                          onChange={(e) => setObsBinId(e.target.value)}
                          className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white"
                        >
                          {bundle.bins.map((b) => (
                            <option key={b.id} value={b.id}>{b.code}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="obs-sku" className="block text-slate-400 mb-1">SKU</label>
                        <select
                          id="obs-sku"
                          value={obsSkuId}
                          onChange={(e) => setObsSkuId(e.target.value)}
                          className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white"
                        >
                          {bundle.skus.map((s) => (
                            <option key={s.id} value={s.id}>{s.code}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="obs-qty" className="block text-slate-400 mb-1">Observed Qty</label>
                        <input
                          id="obs-qty"
                          type="number"
                          min={0}
                          value={obsQty}
                          onChange={(e) => setObsQty(Number(e.target.value))}
                          className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white"
                        />
                      </div>
                      <div>
                        <label htmlFor="obs-src" className="block text-slate-400 mb-1">Source</label>
                        <select
                          id="obs-src"
                          value={obsSource}
                          onChange={(e) => setObsSource(e.target.value as ObservationSource)}
                          className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white"
                        >
                          <option value="MANUAL_COUNT">MANUAL_COUNT</option>
                          <option value="HANDHELD_SCANNER">HANDHELD_SCANNER</option>
                          <option value="SIMULATED_AMR">SIMULATED_AMR</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label htmlFor="obs-hu" className="block text-slate-400 mb-1">Optional HU Code</label>
                      <input
                        id="obs-hu"
                        type="text"
                        value={obsHu}
                        onChange={(e) => setObsHu(e.target.value)}
                        placeholder="e.g. HU-RIX-1001"
                        className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy || activeAudit.status === 'CLOSED'}
                      className="w-full py-2 rounded bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white font-medium cursor-pointer"
                    >
                      Submit Observation Event
                    </button>
                  </form>
                </section>

                <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-2.5 text-xs">
                  <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
                    <Upload className="w-4 h-4 text-teal-400" />
                    Import CSV Observations
                  </h2>
                  <textarea
                    aria-label="CSV observation rows"
                    rows={5}
                    value={csvText}
                    onChange={(e) => setCsvText(e.target.value)}
                    className="w-full rounded bg-[#0B111A] border border-[#233044] p-2 font-mono text-[11px] text-slate-200"
                  />
                  <button
                    type="button"
                    onClick={handleCsvImport}
                    disabled={busy || activeAudit.status === 'CLOSED'}
                    className="w-full py-2 rounded bg-[#1A2332] hover:bg-[#233044] border border-[#2D3E56] text-white font-medium cursor-pointer"
                  >
                    Import CSV Batch
                  </button>
                </section>
              </div>

              {/* Recorded Observations for selected audit */}
              <section className="rounded-lg border border-[#233044] bg-[#111824]">
                <div className="px-4 py-3 border-b border-[#233044] flex items-center justify-between text-xs">
                  <h2 className="text-sm font-semibold text-white">
                    Recorded Observations ({auditDetail?.observations.length ?? 0})
                  </h2>
                  <span className="font-mono text-slate-400">
                    Frozen Snapshots: {auditDetail?.snapshots.length ?? 0}
                  </span>
                </div>
                {!auditDetail || auditDetail.observations.length === 0 ? (
                  <p className="p-4 text-xs text-slate-400">
                    No observations recorded yet for {activeAudit.code}. Submit a manual count, import CSV, or dispatch AMR-T01 in the 3D Twin.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#1E2A3B] text-slate-400">
                          <th className="py-2 px-4 font-medium">Bin / SKU</th>
                          <th className="py-2 px-3 font-medium text-right">Observed</th>
                          <th className="py-2 px-3 font-medium">Source / Device</th>
                          <th className="py-2 px-3 font-medium">Event ID</th>
                          <th className="py-2 px-4 font-medium">Actor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1E2A3B]">
                        {auditDetail.observations.map((o) => (
                          <tr key={o.id}>
                            <td className="py-2 px-4 font-mono text-white">{o.binCode} · {o.skuCode}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-teal-300">
                              {o.observedQuantity}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-300">
                              {o.source} {o.deviceId ? `(${o.deviceId})` : ''}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-400">{o.eventId}</td>
                            <td className="py-2 px-4 text-slate-300">{o.actor}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Persisted Findings for selected audit */}
              <section className="rounded-lg border border-[#233044] bg-[#111824]">
                <div className="px-4 py-3 border-b border-[#233044] flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-white">
                    Computed Findings ({activeFindings.length})
                  </h2>
                  <span className="text-xs font-mono text-slate-400">Deterministic Rule Engine</span>
                </div>
                {activeFindings.length === 0 ? (
                  <p className="p-4 text-xs text-slate-400">
                    No discrepancies persisted yet for {activeAudit.code}. Click "Run Reconciliation" after submitting observations.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#1E2A3B] text-slate-400">
                          <th className="py-2 px-4 font-medium">Bin / SKU</th>
                          <th className="py-2 px-3 font-medium">Type</th>
                          <th className="py-2 px-3 font-medium text-right">Exp / Obs</th>
                          <th className="py-2 px-3 font-medium text-right">Variance</th>
                          <th className="py-2 px-3 font-medium">State</th>
                          <th className="py-2 px-4 font-medium text-right">Review</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1E2A3B]">
                        {activeFindings.map((f) => (
                          <tr key={f.id} className="hover:bg-[#162030]">
                            <td className="py-2.5 px-4 font-mono text-white">{f.binCode} · {f.skuCode}</td>
                            <td className="py-2.5 px-3 font-mono font-semibold text-red-400">
                              {f.findingType}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                              {f.expectedQuantity} / {f.observedQuantity ?? '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-red-400">
                              {f.discrepancy === null ? '—' : f.discrepancy > 0 ? `+${f.discrepancy}` : f.discrepancy}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-slate-300">{f.state}</td>
                            <td className="py-2.5 px-4 text-right">
                              <button
                                type="button"
                                onClick={() => onSelectFinding(f)}
                                className="px-2.5 py-1 rounded bg-teal-600/20 hover:bg-teal-600 text-teal-300 hover:text-white border border-teal-500/40 font-medium cursor-pointer"
                              >
                                Review & SOP
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          ) : (
            <div className="rounded-lg border border-[#233044] bg-[#111824] p-6 text-sm text-slate-400">
              Create an audit session to freeze baseline inventory and begin recording observations.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
