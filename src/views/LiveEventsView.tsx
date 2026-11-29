import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  Bot,
  Check,
  ClipboardCheck,
  Copy,
  Pause,
  Play,
  Plug,
  Radio,
  RefreshCw,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import type { SystemEventCategory, SystemEventItem, WarehouseDetailBundle } from '../domain/types';
import { api } from '../lib/apiClient';
import type { RealtimeConnectionState } from '../lib/realtimeClient';
import { PageGuideStrip } from '../components/PageGuideStrip';

const CATEGORY_META: Record<
  SystemEventCategory,
  { label: string; colorClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  AMR_STATUS: { label: 'AMR Status', colorClass: 'text-amber-300 bg-amber-500/10 border-amber-500/30', icon: Bot },
  BIN_INSPECTION: {
    label: 'Bin Inspection',
    colorClass: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30',
    icon: ShieldAlert,
  },
  ROLE_SWITCH: {
    label: 'Role Switch',
    colorClass: 'text-sky-300 bg-sky-500/10 border-sky-500/30',
    icon: UserCheck,
  },
  AUDIT_EVENT: {
    label: 'Audit & Review',
    colorClass: 'text-teal-300 bg-teal-500/10 border-teal-500/30',
    icon: ClipboardCheck,
  },
  OBSERVATION: {
    label: 'Observation',
    colorClass: 'text-cyan-300 bg-cyan-500/10 border-cyan-500/30',
    icon: Radio,
  },
  SAP_BRIDGE: {
    label: 'SAP Bridge',
    colorClass: 'text-indigo-300 bg-indigo-500/10 border-indigo-500/30',
    icon: Plug,
  },
  SYSTEM: {
    label: 'System',
    colorClass: 'text-slate-300 bg-slate-500/10 border-slate-500/30',
    icon: Activity,
  },
};

function formatEventTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

interface LiveEventFeedWidgetProps {
  events: SystemEventItem[];
  onOpenFullFeed: () => void;
}

/**
 * Compact live audit & system event feed widget embedded on Command Center.
 */
export const LiveEventFeedWidget: React.FC<LiveEventFeedWidgetProps> = ({
  events,
  onOpenFullFeed,
}) => {
  return (
    <section className="rounded-lg border border-[#233044] bg-[#111824] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[#233044]">
        <div className="flex items-center gap-2">
          <Radio className="w-4 h-4 text-[#14B8A6]" />
          <h2 className="text-sm font-semibold text-white">Live Audit &amp; System Event Stream</h2>
        </div>
        <button
          type="button"
          onClick={onOpenFullFeed}
          className="text-xs text-teal-400 hover:text-teal-300 whitespace-nowrap cursor-pointer"
        >
          Open live feed →
        </button>
      </div>

      <div className="divide-y divide-[#1E2A3B] max-h-[340px] overflow-y-auto">
        {events.length === 0 ? (
          <div className="p-4 text-xs text-slate-500">No system or audit events recorded yet.</div>
        ) : (
          events.slice(0, 7).map((ev, idx) => {
            const meta = CATEGORY_META[ev.category] ?? CATEGORY_META.SYSTEM;
            const Icon = meta.icon;
            return (
              <motion.div
                key={ev.id}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.18, delay: Math.min(idx * 0.03, 0.18) }}
                className="px-4 py-2.5 hover:bg-[#162030] transition-colors flex items-start justify-between gap-3 text-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className={`p-1.5 rounded border shrink-0 mt-0.5 ${meta.colorClass}`}>
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-slate-100">{ev.title}</span>
                      {ev.origin === 'SIMULATED' && (
                        <span className="font-mono text-[10px] text-amber-400">SIMULATED</span>
                      )}
                    </div>
                    <div className="text-slate-400 text-[11px] truncate mt-0.5">
                      {ev.actor} ({ev.actorRole})
                      {ev.sapObject ? ` · SAP ${ev.sapObject}` : ''}
                    </div>
                  </div>
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                  {formatEventTime(ev.createdAt)}
                </span>
              </motion.div>
            );
          })
        )}
      </div>
    </section>
  );
};

interface LiveEventsViewProps {
  bundle: WarehouseDetailBundle;
  wsStatus?: RealtimeConnectionState;
}

const FILTER_OPTIONS: Array<{ id: 'ALL' | SystemEventCategory; label: string }> = [
  { id: 'ALL', label: 'All Events' },
  { id: 'AMR_STATUS', label: 'AMR Status' },
  { id: 'BIN_INSPECTION', label: 'Bin Inspections' },
  { id: 'ROLE_SWITCH', label: 'Role Switches' },
  { id: 'AUDIT_EVENT', label: 'Audits & Reviews' },
  { id: 'OBSERVATION', label: 'Observations' },
  { id: 'SAP_BRIDGE', label: 'SAP Bridge' },
];

export const LiveEventsView: React.FC<LiveEventsViewProps> = ({ bundle, wsStatus = 'DISCONNECTED' }) => {
  const [events, setEvents] = useState<SystemEventItem[]>(bundle.recentEvents ?? []);
  const [category, setCategory] = useState<'ALL' | SystemEventCategory>('ALL');
  const [livePolling, setLivePolling] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<SystemEventItem | null>(
    bundle.recentEvents?.[0] ?? null,
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const fetchEvents = useCallback(async () => {
    setRefreshing(true);
    try {
      const list = await api.listEvents({
        warehouseId: bundle.warehouse.id,
        category,
        limit: 60,
      });
      setEvents(list);
      setSelectedEvent((prev) => (prev ? list.find((e) => e.id === prev.id) ?? list[0] ?? null : list[0] ?? null));
    } catch {
      // keep existing rows visible
    } finally {
      setRefreshing(false);
    }
  }, [bundle.warehouse.id, category]);

  useEffect(() => {
    fetchEvents();
  }, [fetchEvents]);

  // Merge real-time WebSocket-pushed bundle.recentEvents immediately when stream is active
  useEffect(() => {
    if (!livePolling || !bundle.recentEvents) return;
    const filtered =
      category === 'ALL'
        ? bundle.recentEvents
        : bundle.recentEvents.filter((e) => e.category === category);
    if (filtered.length === 0) return;
    setEvents((prev) => {
      const merged = new Map<string, SystemEventItem>();
      for (const item of filtered) merged.set(item.id, item);
      for (const item of prev) {
        if (!merged.has(item.id)) merged.set(item.id, item);
      }
      return Array.from(merged.values())
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, 60);
    });
  }, [bundle.recentEvents, category, livePolling]);

  // Fallback polling only if WebSocket is unavailable
  useEffect(() => {
    if (!livePolling || wsStatus === 'CONNECTED') return;
    const timer = window.setInterval(() => {
      fetchEvents();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [livePolling, wsStatus, fetchEvents]);

  const buildCloudEventPayload = (ev: SystemEventItem) => ({
    specversion: '1.0',
    type: `com.waretrace.${ev.category.toLowerCase()}`,
    source: `/warehouses/${ev.warehouseCode ?? bundle.warehouse.code}`,
    id: ev.id,
    time: ev.createdAt,
    sapTarget: ev.sapObject ?? 'SAP_EVENT_MESH',
    data: {
      origin: ev.origin,
      severity: ev.severity,
      title: ev.title,
      detail: ev.detail,
      actor: ev.actor,
      actorRole: ev.actorRole,
      entityRef: ev.entityRef,
      mutatesExpectedInventory: false,
    },
  });

  const handleCopyCloudEvent = (ev: SystemEventItem) => {
    const json = JSON.stringify(buildCloudEventPayload(ev), null, 2);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(json).catch(() => {});
    }
    setCopiedId(ev.id);
    window.setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-[#233044]">
        <div>
          <h1 className="text-xl font-semibold text-white">Live Audit &amp; System Event Feed</h1>
          <p className="text-sm text-slate-400">
            Real-time stream of AMR state transitions, bin inspection timestamps, RBAC role switches, and audit events for {bundle.warehouse.code}.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setLivePolling((v) => !v)}
            className={`px-3 py-1.5 rounded border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              livePolling
                ? 'bg-teal-600/20 border-teal-500/50 text-teal-300'
                : 'bg-[#182232] border-[#233044] text-slate-300'
            }`}
          >
            {livePolling ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {livePolling
              ? wsStatus === 'CONNECTED'
                ? 'Realtime WS Live'
                : 'Live Fallback Sync'
              : 'Stream Paused'}
          </button>
          <button
            type="button"
            onClick={fetchEvents}
            disabled={refreshing}
            className="px-3 py-1.5 rounded bg-[#182232] hover:bg-[#233044] border border-[#2D3E56] text-xs text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <PageGuideStrip
        pageTitle="Live Event Feed"
        summary="Every AMR state transition, bin inspection, audit action, and role switch is logged here with SAP Event Mesh compatibility."
        sapEndpoint="SAP Event Mesh / CloudEvents 1.0"
        steps={[
          {
            label: 'Filter operational streams',
            detail: 'Isolate AMR telemetry, bin QA inspections, RBAC role switches, or audit reconciliation events in one click.',
          },
          {
            label: 'Verify provenance & timestamps',
            detail: 'Each row records exact ISO timestamp, actor, RBAC role, and LIVE vs SIMULATED origin.',
          },
          {
            label: 'Forward to SAP Integration Suite',
            detail: 'Click any event to inspect or copy its ready-to-wire CloudEvents JSON payload for SAP Event Mesh / EWM MFS.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'AMR_STATUS',
            sapObject: 'EWM MFS Telegram',
            direction: 'Outbound → SAP',
            notes: 'Maps AMR mission waypoints and mast state to SAP EWM MFS resource status',
          },
          {
            waretraceField: 'BIN_INSPECTION',
            sapObject: 'QM01 / QALS',
            direction: 'Outbound → SAP',
            notes: 'Triggers quality hold or putaway confirmation on inspection verdict',
          },
          {
            waretraceField: 'ROLE_SWITCH',
            sapObject: 'SU01 / Audit Log',
            direction: 'Outbound → SAP',
            notes: 'Records operator/supervisor identity for SOX & warehouse governance compliance',
          },
        ]}
        sapSamplePayload={{
          specversion: '1.0',
          type: 'com.waretrace.amr_status',
          source: `/warehouses/${bundle.warehouse.code}`,
          sapTarget: 'EWM_MFS_TELEGRAM',
          data: { robotId: 'AMR-T01', state: 'OBSERVATION_READY', targetBin: 'A-01' },
        }}
      />

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTER_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setCategory(opt.id)}
            className={`px-3 py-1.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-all duration-150 ${
              category === opt.id
                ? 'bg-teal-600 text-white'
                : 'bg-[#111824] border border-[#233044] text-slate-300 hover:bg-[#182232] hover:text-white'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Main 2-Column Feed + SAP Event Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-8 rounded-lg border border-[#233044] bg-[#111824] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#233044] flex items-center justify-between text-xs">
            <span className="font-semibold text-white">Event Stream ({events.length} persisted)</span>
            <span className="font-mono text-slate-400">Ordered newest first · Django Channels WS + Supabase DB</span>
          </div>
          <div className="divide-y divide-[#1E2A3B] max-h-[580px] overflow-y-auto">
            {events.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No events match this filter yet. Switch operator roles, run an AMR mission, or record an inspection to watch live entries appear.
              </div>
            ) : (
              events.map((ev, idx) => {
                const meta = CATEGORY_META[ev.category] ?? CATEGORY_META.SYSTEM;
                const Icon = meta.icon;
                const isSelected = selectedEvent?.id === ev.id;
                return (
                  <motion.button
                    key={ev.id}
                    type="button"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.16, delay: Math.min(idx * 0.02, 0.2) }}
                    onClick={() => setSelectedEvent(ev)}
                    className={`w-full text-left px-4 py-3 transition-colors cursor-pointer flex items-start justify-between gap-4 ${
                      isSelected ? 'bg-[#182436]' : 'hover:bg-[#151F2E]'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className={`p-2 rounded border shrink-0 mt-0.5 ${meta.colorClass}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-white">{ev.title}</span>
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0B111A] border border-[#233044] text-slate-300">
                            {meta.label}
                          </span>
                          <span
                            className={`font-mono text-[10px] ${
                              ev.origin === 'SIMULATED' ? 'text-amber-400' : 'text-teal-400'
                            }`}
                          >
                            {ev.origin}
                          </span>
                        </div>
                        <p className="text-xs text-slate-300 leading-relaxed">{ev.detail}</p>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-500">
                          <span>Actor: {ev.actor} ({ev.actorRole})</span>
                          {ev.entityRef && <span>Ref: {ev.entityRef}</span>}
                          {ev.sapObject && <span className="text-indigo-300">SAP: {ev.sapObject}</span>}
                        </div>
                      </div>
                    </div>
                    <div className="text-right font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                      <div>{formatEventTime(ev.createdAt)}</div>
                      <div className="text-[10px] text-slate-500">
                        {new Date(ev.createdAt).toLocaleDateString()}
                      </div>
                    </div>
                  </motion.button>
                );
              })
            )}
          </div>
        </section>

        {/* Right: SAP Event Mesh / CloudEvents Inspector */}
        <section className="xl:col-span-4 rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-3 h-fit">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">SAP Event Mesh Payload</h2>
            {selectedEvent && (
              <button
                type="button"
                onClick={() => handleCopyCloudEvent(selectedEvent)}
                className="px-2.5 py-1 rounded bg-[#182232] hover:bg-[#233044] border border-[#2D3E56] text-[11px] text-slate-200 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedId === selectedEvent.id ? (
                  <Check className="w-3 h-3 text-emerald-400" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                {copiedId === selectedEvent.id ? 'Copied' : 'Copy JSON'}
              </button>
            )}
          </div>

          {selectedEvent ? (
            <div className="space-y-3 text-xs">
              <div className="rounded bg-[#0B111A] border border-[#1E2A3C] p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-400">Event ID</span>
                  <span className="font-mono text-slate-200">{selectedEvent.id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Timestamp (UTC)</span>
                  <span className="font-mono text-slate-200">{selectedEvent.createdAt}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">SAP Target Object</span>
                  <span className="font-mono text-indigo-300">{selectedEvent.sapObject ?? 'SAP_EVENT_MESH'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Origin Tag</span>
                  <span
                    className={`font-mono ${
                      selectedEvent.origin === 'SIMULATED' ? 'text-amber-400' : 'text-teal-400'
                    }`}
                  >
                    {selectedEvent.origin}
                  </span>
                </div>
              </div>

              <pre className="rounded bg-[#0B111A] border border-[#1E2A3C] p-3 text-[11px] font-mono text-teal-200 whitespace-pre-wrap break-words leading-relaxed">
                {JSON.stringify(buildCloudEventPayload(selectedEvent), null, 2)}
              </pre>
            </div>
          ) : (
            <div className="text-xs text-slate-400">Select any event in the stream to inspect its SAP CloudEvents payload.</div>
          )}
        </section>
      </div>
    </div>
  );
};
