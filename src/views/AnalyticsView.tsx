import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Calculator } from 'lucide-react';
import type { WarehouseDetailBundle } from '../domain/types';
import { calculateTransparentCostModel } from '../domain/analytics';
import { PageGuideStrip } from '../components/PageGuideStrip';
import { api } from '../lib/apiClient';

interface AnalyticsViewProps {
  bundle: WarehouseDetailBundle;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({ bundle }) => {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getAnalytics>> | null>(null);

  // User-editable transparent cost model assumptions (never fabricated ROI)
  const [labourRate, setLabourRate] = useState(34);
  const [monthlyInvestigations, setMonthlyInvestigations] = useState(80);
  const [baselineMin, setBaselineMin] = useState(42);
  const [proposedMin, setProposedMin] = useState(18);
  const [monthlyOpex, setMonthlyOpex] = useState(850);

  useEffect(() => {
    api
      .getAnalytics(bundle.warehouse.id)
      .then(setData)
      .catch(() => setData(null));
  }, [bundle.warehouse.id, bundle.audits.length, bundle.findings.length, bundle.missions.length]);

  const costModel = useMemo(
    () =>
      calculateTransparentCostModel({
        labourCostPerHourUsd: labourRate,
        monthlyInvestigations,
        baselineDurationMinutes: baselineMin,
        proposedDurationMinutes: proposedMin,
        monthlyOperatingExpenseUsd: monthlyOpex,
      }),
    [labourRate, monthlyInvestigations, baselineMin, proposedMin, monthlyOpex],
  );

  const workflowComparisonData = [
    {
      stage: 'Monthly Investigation Hrs',
      Baseline: costModel.baselineMonthlyHours,
      Proposed: costModel.proposedMonthlyHours,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-[#233044]">
        <h1 className="text-xl font-semibold text-white">Analytics &amp; Business Impact</h1>
        <p className="text-sm text-slate-400">
          Strictly separated LIVE operational metrics, SIMULATED AMR experiments, and user-editable cost modeling.
        </p>
      </div>

      <PageGuideStrip
        pageTitle="Analytics & SAP Analytics Cloud"
        summary="Compare live operational KPIs separately from simulated AMR runs, adjust labor assumptions, and map metrics to SAP Analytics Cloud."
        sapEndpoint="SAP Analytics Cloud · OData KPI Feed"
        steps={[
          {
            label: 'Observe LIVE vs SIMULATED isolation',
            detail: 'Synthetic AMR tests are never blended into live warehouse accuracy or ERP variance KPIs.',
          },
          {
            label: 'Tune transparent labor assumptions',
            detail: 'Adjust hourly rates and minutes-per-case below to inspect explicit gross vs net monthly formulas.',
          },
          {
            label: 'Feed SAP Analytics Cloud / BW4HANA',
            detail: 'Consume GET /api/v1/analytics/:warehouseId as a direct OData/JSON data source.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'operational.*',
            sapObject: 'SAC Live KPI Model',
            direction: 'Outbound → SAP',
            notes: 'Verified live audit accuracy, quarantined stock, and review turnaround',
          },
          {
            waretraceField: 'synthetic.*',
            sapObject: 'SAP Sandbox / Twin Benchmark',
            direction: 'Outbound → SAP',
            notes: 'Strictly tagged MEASURED_SYNTHETIC for simulation trials only',
          },
        ]}
        sapSamplePayload={{
          Warehouse: bundle.warehouse.code,
          LiveDiscrepancies: data?.operational.discrepanciesDetected ?? 0,
          SyntheticMissions: data?.synthetic.missionsExecuted ?? 0,
          BlendedMetricsAllowed: false,
        }}
      />

      {/* Strictly Classified Operational vs Synthetic Metrics */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Measured Operational Data (LIVE)</h2>
            <span className="font-mono text-[11px] text-teal-400">MEASURED_OPERATIONAL</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Live Audits Completed</div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums mt-1">
                {data?.operational.auditsCompleted ?? 0} / {data?.operational.auditsTotal ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Live Observed Positions</div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums mt-1">
                {data?.operational.observedPositions ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Live Discrepancies</div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums mt-1">
                {data?.operational.discrepanciesDetected ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Quarantined Units</div>
              <div className="font-mono text-xl font-semibold text-amber-400 tabular-nums mt-1">
                {data?.operational.quarantinedUnits ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Reviews Recorded</div>
              <div className="font-mono text-xl font-semibold text-teal-400 tabular-nums mt-1">
                {data?.reviewMetrics.totalReviewsRecorded ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Avg Time to Resolve</div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums mt-1">
                {data?.reviewMetrics.averageTimeToResolveMinutes !== null &&
                data?.reviewMetrics.averageTimeToResolveMinutes !== undefined
                  ? `${data.reviewMetrics.averageTimeToResolveMinutes}m`
                  : 'N/A'}
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Measured Synthetic Experiments (SIMULATED)</h2>
            <span className="font-mono text-[11px] text-amber-400">MEASURED_SYNTHETIC</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Simulated Audits</div>
              <div className="font-mono text-xl font-semibold text-amber-300 tabular-nums mt-1">
                {data?.synthetic.auditsTotal ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">AMR Missions Run</div>
              <div className="font-mono text-xl font-semibold text-amber-300 tabular-nums mt-1">
                {data?.synthetic.missionsExecuted ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Simulated Travel</div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums mt-1">
                {data?.synthetic.totalTravelDistanceMeters ?? 0}m
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Shortages / Excesses</div>
              <div className="font-mono text-xl font-semibold text-red-400 tabular-nums mt-1">
                {data?.synthetic.shortages ?? 0} / {data?.synthetic.excesses ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Sim Open Findings</div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums mt-1">
                {data?.synthetic.openFindings ?? 0}
              </div>
            </div>
            <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3">
              <div className="text-slate-400">Grounded RAG Rate</div>
              <div className="font-mono text-xl font-semibold text-teal-400 tabular-nums mt-1">
                {data?.knowledgeMetrics.groundedAnswerPct !== null &&
                data?.knowledgeMetrics.groundedAnswerPct !== undefined
                  ? `${data.knowledgeMetrics.groundedAnswerPct}%`
                  : 'N/A'}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Findings Breakdown Chart (Live vs Simulated) */}
      <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Persisted Findings by Classification (LIVE vs SIMULATED)</h2>
          <span className="font-mono text-xs text-slate-400">Derived from audit_findings table</span>
        </div>
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data?.findingsByType ?? []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1E2A3B" />
              <XAxis dataKey="type" stroke="#94A3B8" fontSize={11} />
              <YAxis stroke="#94A3B8" fontSize={11} allowDecimals={false} />
              <Tooltip contentStyle={{ backgroundColor: '#0B111A', borderColor: '#233044', fontSize: 12 }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="live" name="LIVE Operational" fill="#0EA5A4" radius={[3, 3, 0, 0]} />
              <Bar dataKey="simulated" name="SIMULATED Experiment" fill="#D97706" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Transparent User-Editable Cost Model */}
      <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Calculator className="w-4 h-4 text-teal-400" />
              Transparent Investigation Labour Cost Model
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Classification: <span className="font-mono text-amber-300">MODELLED_ESTIMATE</span>. Enter your facility assumptions below. Gross potential labour-time value is separated explicitly from net monthly impact after operating expense.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
          <div>
            <label htmlFor="cm-rate" className="block text-slate-400 mb-1">Labour Cost ($/hr)</label>
            <input id="cm-rate" type="number" min={0} value={labourRate} onChange={(e) => setLabourRate(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white" />
          </div>
          <div>
            <label htmlFor="cm-count" className="block text-slate-400 mb-1">Investigations / mo</label>
            <input id="cm-count" type="number" min={0} value={monthlyInvestigations} onChange={(e) => setMonthlyInvestigations(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white" />
          </div>
          <div>
            <label htmlFor="cm-base" className="block text-slate-400 mb-1">Baseline (min/case)</label>
            <input id="cm-base" type="number" min={0} value={baselineMin} onChange={(e) => setBaselineMin(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white" />
          </div>
          <div>
            <label htmlFor="cm-prop" className="block text-slate-400 mb-1">Proposed (min/case)</label>
            <input id="cm-prop" type="number" min={0} value={proposedMin} onChange={(e) => setProposedMin(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white" />
          </div>
          <div>
            <label htmlFor="cm-opex" className="block text-slate-400 mb-1">Operating Exp ($/mo)</label>
            <input id="cm-opex" type="number" min={0} value={monthlyOpex} onChange={(e) => setMonthlyOpex(Number(e.target.value))} className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white" />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 pt-2 border-t border-[#1E2A3B]">
          <div className="lg:col-span-2 space-y-2">
            <div className="text-xs font-semibold text-slate-300">Explicit Formula Breakdown</div>
            {costModel.formulas.map((f, i) => (
              <div
                key={i}
                className="rounded bg-[#0B111A] border border-[#1E2A3B] px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs"
              >
                <div>
                  <span className="text-slate-200 font-medium">{f.label}</span>
                  <div className="font-mono text-[11px] text-slate-500">{f.expression}</div>
                </div>
                <span className="font-mono font-semibold text-teal-400 tabular-nums">{f.value}</span>
              </div>
            ))}
            <p className="text-[11px] text-slate-500 pt-1">
              Note: Modelled estimates reflect user-supplied timing assumptions and do not constitute statistically proven operational ROI without controlled warehouse time-motion trials.
            </p>
          </div>

          <div className="h-52 bg-[#0B111A] rounded border border-[#1E2A3B] p-3">
            <div className="text-[11px] font-mono text-slate-400 mb-1">
              Baseline vs Proposed Monthly Hours (Modelled)
            </div>
            <ResponsiveContainer width="100%" height="88%">
              <BarChart data={workflowComparisonData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E2A3B" />
                <XAxis dataKey="stage" stroke="#94A3B8" fontSize={11} />
                <YAxis stroke="#94A3B8" fontSize={11} />
                <Tooltip contentStyle={{ backgroundColor: '#111824', borderColor: '#233044', fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="Baseline" fill="#475569" radius={[3, 3, 0, 0]} />
                <Bar dataKey="Proposed" fill="#0EA5A4" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>
    </div>
  );
};
