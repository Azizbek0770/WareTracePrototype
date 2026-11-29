import React from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Box,
  ClipboardCheck,
  FileSearch,
  Radio,
  ShieldAlert,
} from 'lucide-react';
import type { AuditFinding, SystemStatus, WarehouseDetailBundle } from '../domain/types';
import { PageGuideStrip } from '../components/PageGuideStrip';
import { LiveEventFeedWidget } from './LiveEventsView';

export type NavSection =
  | 'command'
  | 'inventory'
  | 'receiving'
  | 'inspection'
  | 'audits'
  | 'events'
  | 'twin'
  | 'missions'
  | 'knowledge'
  | 'optimization'
  | 'analytics';

interface CommandCenterViewProps {
  bundle: WarehouseDetailBundle;
  systemStatus: SystemStatus | null;
  onNavigate: (section: NavSection) => void;
  onSelectFinding: (finding: AuditFinding) => void;
  onLaunchSignatureScenario: () => void;
}

export const CommandCenterView: React.FC<CommandCenterViewProps> = ({
  bundle,
  systemStatus,
  onNavigate,
  onSelectFinding,
  onLaunchSignatureScenario,
}) => {
  const totalExpectedUnits = bundle.inventory.reduce((sum, r) => sum + r.expectedQuantity, 0);
  const totalQuarantinedUnits = bundle.inventory.reduce((sum, r) => sum + r.quarantinedQuantity, 0);
  const activeAudits = bundle.audits.filter((a) => a.status !== 'CLOSED');
  const openFindings = bundle.findings.filter(
    (f) => f.state === 'OPEN' || f.state === 'IN_REVIEW' || f.state === 'ESCALATED',
  );
  const reviewBacklog = openFindings.filter((f) => f.findingType !== 'INCOMPLETE_COVERAGE');
  const binA01Inv = bundle.inventory.find((i) => i.binCode === 'A-01' && i.skuCode === 'SKU-001');

  const totalChecked = bundle.audits.reduce((s, a) => s + a.observationCount, 0);
  const discrepancyCount = bundle.findings.filter(
    (f) => f.findingType === 'MISSING' || f.findingType === 'EXCESS',
  ).length;
  const accuracyPct =
    totalChecked > 0
      ? Math.max(0, Number((((totalChecked - discrepancyCount) / totalChecked) * 100).toFixed(1)))
      : null;

  const migrationCount = systemStatus?.migrationsApplied.length ?? 5;
  const dbLabel =
    systemStatus?.database === 'SUPABASE_POSTGRES_CONNECTED'
      ? 'Supabase Postgres'
      : systemStatus?.database === 'POSTGRES_CONNECTED'
        ? 'PostgreSQL'
        : 'Local SQLite Fallback';

  const kpiCards = [
    {
      label: 'Expected Available Stock',
      value: totalExpectedUnits.toLocaleString(),
      valueClass: 'text-white',
      meta: `LIVE · ${bundle.inventory.filter((i) => i.expectedQuantity > 0).length} active bins`,
    },
    {
      label: 'Quarantined Units',
      value: String(totalQuarantinedUnits),
      valueClass: 'text-amber-400',
      meta: 'LIVE · Excluded from picks',
    },
    {
      label: 'Active Audits',
      value: String(activeAudits.length),
      valueClass: 'text-teal-400',
      meta: `${bundle.audits.length} sessions · ${bundle.bins.length} bins`,
    },
    {
      label: 'Review Backlog',
      value: String(reviewBacklog.length),
      valueClass: reviewBacklog.length > 0 ? 'text-red-400' : 'text-emerald-400',
      meta: `${openFindings.length} open findings`,
    },
    {
      label: 'Observed Accuracy',
      value: accuracyPct !== null ? `${accuracyPct}%` : 'N/A',
      valueClass: 'text-white',
      meta: `${totalChecked} observed positions`,
    },
  ];

  return (
    <div className="space-y-5">
      {/* Operational Header + Signature E2E Scenario Entry Point */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-4 border-b border-[#233044]">
        <div>
          <div className="text-xs font-mono text-slate-400">
            {bundle.warehouse.code} · {bundle.warehouse.facilityLocation} · {bundle.racks.length} Racks · {bundle.bins.length} Bins
          </div>
          <h1 className="text-2xl font-semibold text-white mt-1">
            {bundle.warehouse.name} — Command Center
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-2xl">
            Monitor stock baselines, live AMR and audit events, and supervisor reviews from one workspace.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onLaunchSignatureScenario}
            className="px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 text-white text-xs sm:text-sm font-medium flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Bot className="w-4 h-4" />
            Launch A-01 AMR Investigation
          </button>
          <button
            type="button"
            onClick={() => onNavigate('events')}
            className="px-3.5 py-2 rounded-md bg-[#1A2332] hover:bg-[#233044] border border-[#2D3E56] text-slate-200 text-xs sm:text-sm font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Radio className="w-3.5 h-3.5 text-teal-400" />
            Live Feed
          </button>
          <button
            type="button"
            onClick={() => onNavigate('audits')}
            className="px-3.5 py-2 rounded-md bg-[#1A2332] hover:bg-[#233044] border border-[#2D3E56] text-slate-200 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            Audit Center
          </button>
        </div>
      </div>

      {/* Low-Perplexity Onboarding & SAP S/4HANA Integration Guide */}
      <PageGuideStrip
        pageTitle="Command Center & SAP Overview"
        summary="New to WARETRACE? Follow 3 guided steps to run an AMR audit or map this workspace directly to SAP S/4HANA & EWM."
        sapEndpoint="OData V4 · API_WAREHOUSE_STOCK_2"
        steps={[
          {
            label: 'Inspect baseline stock & live events',
            detail: 'Review expected inventory, quarantined units, and the live event feed without touching ERP stock.',
          },
          {
            label: 'Dispatch AMR-T01 in the 3D Twin',
            detail: 'Click "Launch A-01 AMR Investigation" or pick any bin across Aisles 1–3 to watch A* routing and scan capture.',
          },
          {
            label: 'Reconcile & sync to SAP EWM',
            detail: 'Submit observations, verify SOP citations, record supervisor approval, and export the SAP Physical Inventory payload.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'Warehouse / Bins',
            sapObject: '/SCWM/LAGP',
            direction: 'Inbound → WT',
            notes: 'Syncs storage types, aisles, bin coordinates, and weight/unit limits',
          },
          {
            waretraceField: 'Expected Inventory',
            sapObject: 'API_WAREHOUSE_STOCK_2',
            direction: 'Inbound → WT',
            notes: 'Read-only baseline; observations never silently alter SAP stock',
          },
          {
            waretraceField: 'Approved Adjustments',
            sapObject: 'API_PHYSICAL_INVENTORY_DOC',
            direction: 'Outbound → SAP',
            notes: 'Supervisor-approved variances emit Physical Inventory count documents',
          },
          {
            waretraceField: 'Live Event Stream',
            sapObject: 'SAP Event Mesh (CloudEvents)',
            direction: 'Outbound → SAP',
            notes: 'Publishes AMR status, QA verdicts, and RBAC role switches in real time',
          },
        ]}
        sapSamplePayload={{
          Warehouse: bundle.warehouse.code,
          SAPEndpoint: '/sap/opu/odata4/sap/api_warehouse_stock_2/srvd_a2x/sap/warehousestock/0001',
          ExpectedUnits: totalExpectedUnits,
          QuarantinedUnits: totalQuarantinedUnits,
          OpenReviewBacklog: reviewBacklog.length,
          GovernancePolicy: 'SUPERVISOR_GATE_REQUIRED',
        }}
      />

      {/* KPI Strip — 100% derived from persisted SQLite records */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        {kpiCards.map((card, idx) => (
          <motion.div
            key={card.label}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, delay: idx * 0.04 }}
            className="rounded-lg border border-[#233044] hover:border-[#324663] bg-[#111824] p-4 transition-colors"
          >
            <div className="text-xs text-slate-400">{card.label}</div>
            <div className={`font-mono text-2xl font-semibold tabular-nums mt-1 ${card.valueClass}`}>
              {card.value}
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono truncate">{card.meta}</div>
          </motion.div>
        ))}
      </div>

      {/* Signature Workflow Verification Banner for RIX-DEMO A-01 */}
      {binA01Inv && (
        <div className="rounded-lg border border-[#233044] bg-[#111824] p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-mono text-teal-400">
              GUIDED WORKFLOW · {bundle.warehouse.code} BIN A-01 READY
            </div>
            <div className="text-sm text-slate-200">
              Bin <span className="font-mono font-semibold text-white">A-01</span> holds{' '}
              <span className="font-mono font-semibold text-white">{binA01Inv.expectedQuantity} units</span> of{' '}
              <span className="font-mono text-slate-100">{binA01Inv.skuCode}</span> (rev. {binA01Inv.revision}). Dispatch AMR-T01 to simulate observing 6 units, reconcile the −2 shortage, review SOP citations, and sign off.
            </div>
          </div>
          <button
            type="button"
            onClick={onLaunchSignatureScenario}
            className="px-3.5 py-2 rounded-md bg-[#1A2332] hover:bg-teal-600 border border-teal-500/40 text-teal-300 hover:text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            Open Twin &amp; Dispatch AMR
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main 2-column Operational Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left 2 cols: Open Findings Queue + Recent Ledger Activity */}
        <div className="xl:col-span-2 space-y-6">
          <section className="rounded-lg border border-[#233044] bg-[#111824]">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#233044]">
              <h2 className="text-sm font-semibold text-white">Unresolved Audit Findings &amp; Review Queue</h2>
              <button
                type="button"
                onClick={() => onNavigate('audits')}
                className="text-xs text-teal-400 hover:text-teal-300 cursor-pointer"
              >
                View all audits →
              </button>
            </div>
            {openFindings.length === 0 ? (
              <div className="p-6 text-sm text-slate-400 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <span>No unresolved audit findings in {bundle.warehouse.code}. Run a manual count or simulated AMR mission to test deterministic reconciliation.</span>
                <button
                  type="button"
                  onClick={onLaunchSignatureScenario}
                  className="px-3 py-1.5 rounded bg-[#1A2332] hover:bg-[#233044] text-xs text-teal-300 border border-[#2D3E56] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Start AMR Audit
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#1E2A3B] text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Bin / SKU</th>
                      <th className="py-2.5 px-3 font-medium">Classification</th>
                      <th className="py-2.5 px-3 font-medium text-right">Exp / Obs</th>
                      <th className="py-2.5 px-3 font-medium text-right">Variance</th>
                      <th className="py-2.5 px-3 font-medium">Source / Origin</th>
                      <th className="py-2.5 px-3 font-medium">State</th>
                      <th className="py-2.5 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2A3B]">
                    {openFindings.slice(0, 6).map((f) => (
                      <tr key={f.id} className="hover:bg-[#162030] transition-colors">
                        <td className="py-2.5 px-4 font-mono text-slate-100">
                          {f.binCode} · {f.skuCode}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`font-mono font-medium ${
                              f.findingType === 'MISSING'
                                ? 'text-red-400'
                                : f.findingType === 'INCOMPLETE_COVERAGE'
                                ? 'text-slate-400'
                                : 'text-amber-400'
                            }`}
                          >
                            {f.findingType}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                          {f.expectedQuantity} / {f.observedQuantity ?? '—'}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                            (f.discrepancy ?? 0) < 0 ? 'text-red-400' : 'text-amber-400'
                          }`}
                        >
                          {f.discrepancy === null ? '—' : f.discrepancy > 0 ? `+${f.discrepancy}` : f.discrepancy}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-400">
                          {f.source} · <span className={f.origin === 'SIMULATED' ? 'text-amber-400' : 'text-teal-400'}>{f.origin}</span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-300">{f.state}</td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => onSelectFinding(f)}
                            className="px-2.5 py-1 rounded bg-teal-600/20 hover:bg-teal-600 text-teal-300 hover:text-white border border-teal-500/40 font-medium cursor-pointer transition-colors"
                          >
                            Investigate
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Warehouse Activity Timeline */}
          <section className="rounded-lg border border-[#233044] bg-[#111824]">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#233044]">
              <h2 className="text-sm font-semibold text-white">Warehouse Inventory Ledger Timeline</h2>
              <button
                type="button"
                onClick={() => onNavigate('inventory')}
                className="text-xs text-teal-400 hover:text-teal-300 cursor-pointer"
              >
                Open Inventory →
              </button>
            </div>
            <div className="divide-y divide-[#1E2A3B]">
              {bundle.transactions.slice(0, 6).map((tx) => (
                <div key={tx.id} className="px-4 py-2.5 flex items-center justify-between gap-4 text-xs hover:bg-[#162030] transition-colors">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-slate-200">
                      <span className="font-mono font-semibold text-teal-400">{tx.transactionType}</span>
                      <span>·</span>
                      <span className="font-mono">{tx.binCode ?? 'DOCK'}</span>
                      <span>·</span>
                      <span className="font-mono">{tx.skuCode}</span>
                      <span className="font-mono tabular-nums text-slate-300">
                        ({tx.quantityDelta > 0 ? `+${tx.quantityDelta}` : tx.quantityDelta})
                      </span>
                    </div>
                    <div className="text-slate-400 truncate mt-0.5">
                      {tx.reason} · Actor: {tx.actor} · rev.{tx.previousRevision}→{tx.newRevision}
                    </div>
                  </div>
                  <span className="font-mono text-slate-500 whitespace-nowrap shrink-0">
                    {new Date(tx.createdAt).toLocaleDateString()}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Right col: Live Audit & System Event Stream, System Posture, Recent Inspections, Shortcuts */}
        <div className="space-y-6">
          <LiveEventFeedWidget
            events={bundle.recentEvents ?? []}
            onOpenFullFeed={() => onNavigate('events')}
          />

          <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-3">
            <h2 className="text-sm font-semibold text-white">Operational Warnings &amp; System Posture</h2>
            {totalQuarantinedUnits > 0 && (
              <div className="rounded border border-amber-700/50 bg-amber-950/30 p-3 text-xs text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Quarantine Segregation Active</div>
                  <div className="text-amber-200/80 mt-0.5">
                    {totalQuarantinedUnits} unit(s) held in Quarantine Cage. Excluded from normal pickable inventory.
                  </div>
                </div>
              </div>
            )}
            <div className="rounded border border-[#233044] bg-[#0B111A] p-3 text-xs space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-400">Database &amp; Migrations</span>
                <span className="font-mono text-slate-200">
                  {dbLabel} · {migrationCount} applied
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Realtime Transport</span>
                <span className="font-mono text-emerald-400">
                  {systemStatus?.realtimeTransport ?? 'DJANGO_CHANNELS_WS'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">RAG Provider</span>
                <span className="font-mono text-teal-400">
                  {systemStatus?.ragProvider === 'GEMINI_CONFIGURED'
                    ? `Gemini (${systemStatus.llmModel})`
                    : 'Offline Retrieval Only'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Simulated AMR Missions</span>
                <span className="font-mono text-amber-400 tabular-nums">
                  {bundle.missions.length} recorded
                </span>
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Recently Inspected Handling Units</h2>
              <button
                type="button"
                onClick={() => onNavigate('inspection')}
                className="text-xs text-teal-400 hover:text-teal-300 cursor-pointer"
              >
                Inspect →
              </button>
            </div>
            <div className="space-y-2">
              {bundle.inspections.slice(0, 4).map((insp) => (
                <div key={insp.id} className="rounded border border-[#1E2A3B] bg-[#0B111A] p-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-slate-100">
                      {insp.huCode} · {insp.skuCode}
                    </span>
                    <span
                      className={`font-mono font-semibold ${
                        insp.verdict === 'FAIL' ? 'text-red-400' : 'text-emerald-400'
                      }`}
                    >
                      {insp.verdict}
                    </span>
                  </div>
                  <p className="text-slate-400 mt-1 line-clamp-2">{insp.notes}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-2">
            <h2 className="text-sm font-semibold text-white mb-2">Workflow Shortcuts</h2>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onNavigate('receiving')}
                className="p-2.5 rounded border border-[#233044] bg-[#0B111A] hover:border-teal-500/50 text-left text-xs text-slate-200 flex items-center gap-2 cursor-pointer transition-colors"
              >
                <Box className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                Receiving &amp; QR
              </button>
              <button
                type="button"
                onClick={() => onNavigate('inspection')}
                className="p-2.5 rounded border border-[#233044] bg-[#0B111A] hover:border-teal-500/50 text-left text-xs text-slate-200 flex items-center gap-2 cursor-pointer transition-colors"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                Quarantine QA
              </button>
              <button
                type="button"
                onClick={() => onNavigate('knowledge')}
                className="p-2.5 rounded border border-[#233044] bg-[#0B111A] hover:border-teal-500/50 text-left text-xs text-slate-200 flex items-center gap-2 cursor-pointer transition-colors"
              >
                <FileSearch className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                SOP Knowledge
              </button>
              <button
                type="button"
                onClick={() => onNavigate('optimization')}
                className="p-2.5 rounded border border-[#233044] bg-[#0B111A] hover:border-teal-500/50 text-left text-xs text-slate-200 flex items-center gap-2 cursor-pointer transition-colors"
              >
                <ClipboardCheck className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                Optimization Lab
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
