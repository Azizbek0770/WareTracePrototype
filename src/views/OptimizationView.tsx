import React, { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, Package, Sliders, X } from 'lucide-react';
import type { OptimizationScenario, UserRole, WarehouseDetailBundle } from '../domain/types';
import type {
  AuditPriorityItem,
  RepackagingEvaluation,
  StorageProposal,
} from '../domain/optimization';
import { PageGuideStrip } from '../components/PageGuideStrip';
import { api } from '../lib/apiClient';

interface OptimizationViewProps {
  bundle: WarehouseDetailBundle;
  activeRole: UserRole;
  onDispatchAmrToBin: (binId: string) => void;
}

export const OptimizationView: React.FC<OptimizationViewProps> = ({
  bundle,
  activeRole,
  onDispatchAmrToBin,
}) => {
  const defaultSku = bundle.skus[0];
  const [selectedSkuId, setSelectedSkuId] = useState(defaultSku?.id ?? '');
  const [itemL, setItemL] = useState(defaultSku?.lengthCm ?? 24);
  const [itemW, setItemW] = useState(defaultSku?.widthCm ?? 16);
  const [itemH, setItemH] = useState(defaultSku?.heightCm ?? 12);
  const [itemWeight, setItemWeight] = useState(defaultSku?.weightKg ?? 2.6);
  const [quantity, setQuantity] = useState(24);
  const [fragile, setFragile] = useState(defaultSku?.fragile ?? true);
  const [maxWeight, setMaxWeight] = useState(25);

  const [repackEval, setRepackEval] = useState<RepackagingEvaluation | null>(null);
  const [storageProposals, setStorageProposals] = useState<StorageProposal[]>([]);
  const [storageStats, setStorageStats] = useState<{
    overutilizedBinCount: number;
    averageUtilizationPct: number;
  }>({ overutilizedBinCount: 0, averageUtilizationPct: 0 });
  const [auditPriorities, setAuditPriorities] = useState<AuditPriorityItem[]>([]);
  const [savedScenarios, setSavedScenarios] = useState<OptimizationScenario[]>([]);

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadWarehouseOpt = async () => {
    try {
      const res = await api.getWarehouseOptimization(bundle.warehouse.id);
      setStorageProposals(res.storage.proposals);
      setStorageStats({
        overutilizedBinCount: res.storage.overutilizedBinCount,
        averageUtilizationPct: res.storage.averageUtilizationPct,
      });
      setAuditPriorities(res.auditPriorities);
      setSavedScenarios(res.savedScenarios);
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    loadWarehouseOpt();
  }, [bundle.warehouse.id, bundle.inventory, bundle.findings]);

  const handleSkuPreset = (skuId: string) => {
    setSelectedSkuId(skuId);
    const sku = bundle.skus.find((s) => s.id === skuId);
    if (sku) {
      setItemL(sku.lengthCm);
      setItemW(sku.widthCm);
      setItemH(sku.heightCm);
      setItemWeight(sku.weightKg);
      setFragile(sku.fragile);
    }
  };

  const handleEvaluateRepackaging = async (saveScenario: boolean) => {
    setErr(null);
    setMsg(null);
    try {
      const sku = bundle.skus.find((s) => s.id === selectedSkuId);
      const res = await api.evaluateRepackaging({
        warehouseId: bundle.warehouse.id,
        name: `Repackaging ${sku?.code ?? 'Custom'} × ${quantity}`,
        itemLengthCm: Number(itemL),
        itemWidthCm: Number(itemW),
        itemHeightCm: Number(itemH),
        itemWeightKg: Number(itemWeight),
        quantity: Number(quantity),
        fragile,
        maxCartonWeightKg: Number(maxWeight),
        saveScenario,
      });
      setRepackEval(res.evaluation);
      if (saveScenario) {
        setMsg('Saved heuristic repackaging proposal to supervisor approval queue.');
        await loadWarehouseOpt();
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Repackaging constraint check failed.');
    }
  };

  const handleSaveRelocationProposal = async (proposal: StorageProposal) => {
    setErr(null);
    setMsg(null);
    try {
      await api.saveOptimizationScenario({
        warehouseId: bundle.warehouse.id,
        scenarioType: 'STORAGE',
        name: `Relocate ${proposal.skuCode}: ${proposal.sourceBinCode} → ${proposal.targetBinCode}`,
        algorithmNote: 'Heuristic capacity & accessibility slotting proposal; awaits supervisor approval.',
        inputJson: { ...proposal },
        resultJson: { rationale: proposal.rationale },
      });
      setMsg(`Saved relocation proposal (${proposal.sourceBinCode} → ${proposal.targetBinCode}) as PROPOSED.`);
      await loadWarehouseOpt();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save proposal.');
    }
  };

  const handleScenarioDecision = async (scenarioId: string, status: 'APPROVED' | 'REJECTED') => {
    setErr(null);
    setMsg(null);
    try {
      await api.decideOptimizationScenario(scenarioId, status);
      setMsg(`Scenario ${scenarioId} marked ${status}.`);
      await loadWarehouseOpt();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Supervisor authorization required.');
    }
  };

  const chartData =
    repackEval?.scenarios.map((s) => ({
      name: s.cartonId,
      utilization: s.feasible ? s.spaceUtilizationPct : 0,
      cartons: s.cartonsNeeded,
    })) ?? [];

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-[#233044]">
        <h1 className="text-xl font-semibold text-white">Optimization Laboratory</h1>
        <p className="text-sm text-slate-400">
          Heuristic 3D repackaging, storage slotting proposals, and multi-criteria audit prioritization for {bundle.warehouse.code}.
        </p>
      </div>

      <PageGuideStrip
        pageTitle="Optimization & SAP EWM Slotting"
        summary="Simulate carton fits, review high-pressure bin relocations, and approve proposals before generating SAP EWM warehouse tasks."
        sapEndpoint="SAP EWM · /SCWM/SLOT & Packaging Spec"
        steps={[
          {
            label: 'Test cartonization constraints',
            detail: 'Pick a SKU preset and click Evaluate Scenarios to verify 3D fit, weight caps, and fragile upright rules.',
          },
          {
            label: 'Queue slotting relocations',
            detail: 'Save high-utilization bin relocation proposals for supervisor approval — nothing moves automatically.',
          },
          {
            label: 'Dispatch AMR to top priority bins',
            detail: 'Use Documented Audit Prioritization to dispatch AMR-T01 to high-risk bins in one click.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'Repackaging Scenario',
            sapObject: '/SCWM/PACKSPEC',
            direction: 'Outbound → SAP',
            notes: 'Approved carton layouts map to SAP EWM Packaging Specifications',
          },
          {
            waretraceField: 'Storage Relocation',
            sapObject: '/SCWM/SLOT / Ad-Hoc WT',
            direction: 'Outbound → SAP',
            notes: 'Approved bin moves create internal Warehouse Tasks (Process Type 3040)',
          },
        ]}
        sapSamplePayload={{
          Warehouse: bundle.warehouse.code,
          WarehouseProcessType: '3040',
          SlottingMode: 'PROPOSAL_APPROVAL_REQUIRED',
          OverutilizedBins: storageStats.overutilizedBinCount,
        }}
      />

      {err && <div className="p-3 rounded bg-red-950/60 border border-red-800/70 text-xs text-red-200">{err}</div>}
      {msg && <div className="p-3 rounded bg-teal-950/50 border border-teal-700/60 text-xs text-teal-200">{msg}</div>}

      {/* 1. Repackaging Heuristic Evaluator */}
      <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Package className="w-4 h-4 text-teal-400" />
              Repackaging Constraint Evaluator (Heuristic 3D Fit)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Validates orthogonal 3D packing, carton weight caps, and upright fragile stacking limits. Explicitly heuristic — does not claim global mixed-orientation optimality.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleEvaluateRepackaging(false)}
              className="px-3.5 py-1.5 rounded bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              Evaluate Scenarios
            </button>
            <button
              type="button"
              onClick={() => handleEvaluateRepackaging(true)}
              className="px-3.5 py-1.5 rounded bg-[#1A2332] hover:bg-[#233044] border border-[#2D3E56] text-slate-200 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              Save Proposal
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-xs">
          <div className="col-span-2">
            <label htmlFor="opt-sku" className="block text-slate-400 mb-1">SKU Preset</label>
            <select
              id="opt-sku"
              value={selectedSkuId}
              onChange={(e) => handleSkuPreset(e.target.value)}
              className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white"
            >
              {bundle.skus.map((s) => (
                <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="opt-l" className="block text-slate-400 mb-1">L (cm)</label>
            <input id="opt-l" type="number" step="0.5" value={itemL} onChange={(e) => setItemL(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white" />
          </div>
          <div>
            <label htmlFor="opt-w" className="block text-slate-400 mb-1">W (cm)</label>
            <input id="opt-w" type="number" step="0.5" value={itemW} onChange={(e) => setItemW(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white" />
          </div>
          <div>
            <label htmlFor="opt-h" className="block text-slate-400 mb-1">H (cm)</label>
            <input id="opt-h" type="number" step="0.5" value={itemH} onChange={(e) => setItemH(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white" />
          </div>
          <div>
            <label htmlFor="opt-wt" className="block text-slate-400 mb-1">Wt (kg)</label>
            <input id="opt-wt" type="number" step="0.1" value={itemWeight} onChange={(e) => setItemWeight(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white" />
          </div>
          <div>
            <label htmlFor="opt-qty" className="block text-slate-400 mb-1">Qty</label>
            <input id="opt-qty" type="number" min={1} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white" />
          </div>
          <div className="flex flex-col justify-between">
            <label htmlFor="opt-maxwt" className="block text-slate-400 mb-1">Cap (kg)</label>
            <div className="flex items-center gap-2">
              <input id="opt-maxwt" type="number" value={maxWeight} onChange={(e) => setMaxWeight(Number(e.target.value))} className="w-16 rounded bg-[#0B111A] border border-[#233044] px-2 py-1.5 font-mono text-white" />
              <label className="inline-flex items-center gap-1 text-slate-300 cursor-pointer">
                <input type="checkbox" checked={fragile} onChange={(e) => setFragile(e.target.checked)} className="accent-teal-500" />
                Fragile
              </label>
            </div>
          </div>
        </div>

        {repackEval && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 pt-2 border-t border-[#1E2A3B]">
            <div className="lg:col-span-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#1E2A3B] text-slate-400">
                    <th className="py-2 pr-3 font-medium">Carton</th>
                    <th className="py-2 px-2 font-medium text-right">Units/Ctn</th>
                    <th className="py-2 px-2 font-medium text-right">Cartons</th>
                    <th className="py-2 px-2 font-medium text-right">Gross Wt</th>
                    <th className="py-2 px-2 font-medium text-right">Space Util</th>
                    <th className="py-2 pl-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2A3B]">
                  {repackEval.scenarios.map((s) => (
                    <tr key={s.cartonId}>
                      <td className="py-2 pr-3 text-slate-200">{s.cartonLabel}</td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">{s.unitsPerCarton}</td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">{s.cartonsNeeded}</td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">{s.grossWeightPerCartonKg} kg</td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-teal-400">
                        {s.feasible ? `${s.spaceUtilizationPct}%` : '—'}
                      </td>
                      <td className="py-2 pl-2 text-xs">
                        {s.feasible ? (
                          repackEval.recommendedScenario?.cartonId === s.cartonId ? (
                            <span className="font-mono text-emerald-400 font-semibold">RECOMMENDED</span>
                          ) : (
                            <span className="font-mono text-slate-400">FEASIBLE</span>
                          )
                        ) : (
                          <span className="text-red-400">{s.rejectionReason}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="h-48 bg-[#0B111A] rounded border border-[#1E2A3B] p-2">
              <div className="text-[11px] font-mono text-slate-400 mb-1 px-1">
                Space Utilization % by Carton (Heuristic)
              </div>
              <ResponsiveContainer width="100%" height="86%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E2A3B" />
                  <XAxis dataKey="name" stroke="#94A3B8" fontSize={11} />
                  <YAxis stroke="#94A3B8" fontSize={11} domain={[0, 100]} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#111824', borderColor: '#233044', fontSize: 12 }}
                  />
                  <Bar dataKey="utilization" fill="#0EA5A4" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </section>

      {/* 2. Storage Relocation Proposals & Audit Prioritization */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
                <Sliders className="w-4 h-4 text-teal-400" />
                Storage Slotting Proposals
              </h2>
              <p className="text-xs text-slate-400">
                Avg storage utilization: <span className="font-mono text-white">{storageStats.averageUtilizationPct}%</span> · High-pressure bins (≥80%):{' '}
                <span className="font-mono text-amber-400">{storageStats.overutilizedBinCount}</span>
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            {storageProposals.length === 0 ? (
              <p className="text-xs text-slate-400">All storage bins are currently within balanced capacity limits.</p>
            ) : (
              storageProposals.map((p, idx) => (
                <div key={idx} className="rounded border border-[#1E2A3B] bg-[#0B111A] p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between font-mono">
                    <span className="text-white font-semibold">
                      {p.skuCode}: {p.sourceBinCode} → {p.targetBinCode}
                    </span>
                    <span className="text-teal-400">
                      {p.currentUtilizationPct}% → {p.projectedSourceUtilizationPct}%
                    </span>
                  </div>
                  <p className="text-slate-400">{p.rationale}</p>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => handleSaveRelocationProposal(p)}
                      className="px-2.5 py-1 rounded bg-[#1A2332] hover:bg-teal-600 text-slate-200 hover:text-white border border-[#2D3E56] cursor-pointer"
                    >
                      Queue Proposal for Approval
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Saved Proposals Queue */}
          {savedScenarios.length > 0 && (
            <div className="pt-3 border-t border-[#1E2A3B] space-y-2">
              <div className="text-xs font-semibold text-slate-300">
                Saved Scenarios (Supervisor Approval Gate · Role: {activeRole})
              </div>
              {savedScenarios.slice(0, 5).map((sc) => (
                <div key={sc.id} className="rounded border border-[#1E2A3B] bg-[#0B111A] p-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="text-slate-200 truncate font-medium">{sc.name}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {sc.scenarioType} · {sc.status} · by {sc.createdBy}
                    </div>
                  </div>
                  {sc.status === 'PROPOSED' ? (
                    <div className="flex gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleScenarioDecision(sc.id, 'APPROVED')}
                        aria-label={`Approve ${sc.name}`}
                        className="p-1.5 rounded bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleScenarioDecision(sc.id, 'REJECTED')}
                        aria-label={`Reject ${sc.name}`}
                        className="p-1.5 rounded bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <span className={`font-mono text-[11px] ${sc.status === 'APPROVED' ? 'text-emerald-400' : 'text-red-400'}`}>
                      {sc.status}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 3. Multi-Criteria Audit Prioritization */}
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Documented Audit Prioritization</h2>
            <p className="text-xs text-slate-400">
              Ranked by open findings, observation age, persisted SKU valuation (never fabricated when null), and AMR travel distance.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2A3B] text-slate-400">
                  <th className="py-2 pr-2 font-medium">Bin / SKU</th>
                  <th className="py-2 px-2 font-medium text-right">Score</th>
                  <th className="py-2 px-2 font-medium">Documented Basis</th>
                  <th className="py-2 pl-2 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2A3B]">
                {auditPriorities.slice(0, 8).map((item) => (
                  <tr key={`${item.binId}-${item.skuId}`}>
                    <td className="py-2 pr-2 font-mono text-white whitespace-nowrap">
                      {item.binCode} · {item.skuCode}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-amber-400">
                      {item.score}
                    </td>
                    <td className="py-2 px-2 text-slate-400">
                      <div>{item.reasons.join(' · ')}</div>
                      <div className="text-[11px] text-slate-500">{item.valuationBasis}</div>
                    </td>
                    <td className="py-2 pl-2 text-right">
                      <button
                        type="button"
                        onClick={() => onDispatchAmrToBin(item.binId)}
                        className="px-2 py-1 rounded bg-[#1A2332] hover:bg-teal-600 text-teal-300 hover:text-white border border-[#2D3E56] whitespace-nowrap cursor-pointer"
                      >
                        Assign AMR
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
