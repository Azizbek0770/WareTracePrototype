import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Box,
  Check,
  ChevronRight,
  ClipboardCheck,
  Compass,
  LayoutDashboard,
  Menu,
  PackageCheck,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sliders,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  AuditFinding,
  SystemStatus,
  UserRole,
  Warehouse,
  WarehouseDetailBundle,
} from './domain/types';
import { api, setAuthToken } from './lib/apiClient';
import { realtimeClient, type RealtimeConnectionState } from './lib/realtimeClient';
import { CommandCenterView, type NavSection } from './views/CommandCenterView';
import { InventoryView } from './views/InventoryView';
import { ReceivingInspectionView } from './views/ReceivingInspectionView';
import { AuditCenterView } from './views/AuditCenterView';
import { LiveEventsView } from './views/LiveEventsView';
import { DigitalTwinMissionView } from './views/DigitalTwinMissionView';
import { KnowledgeView } from './views/KnowledgeView';
import { OptimizationView } from './views/OptimizationView';
import { AnalyticsView } from './views/AnalyticsView';
import { FindingReviewDrawer } from './components/FindingReviewDrawer';
import type { PutawayJobRequest } from './domain/putawayShuttleMachine';

interface NavGroup {
  label: string;
  items: Array<{
    id: NavSection;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Operations',
    items: [
      { id: 'command', label: 'Command Center', shortLabel: 'Command', icon: LayoutDashboard },
      { id: 'inventory', label: 'Inventory & Locations', shortLabel: 'Inventory', icon: Box },
      { id: 'receiving', label: 'Receiving & Identification', shortLabel: 'Receiving', icon: PackageCheck },
      { id: 'inspection', label: 'Inspection & Quarantine', shortLabel: 'Inspection', icon: ShieldAlert },
    ],
  },
  {
    label: 'Audit & Spatial Twin',
    items: [
      { id: 'audits', label: 'Inventory Audit Center', shortLabel: 'Audits', icon: ClipboardCheck },
      { id: 'events', label: 'Live Event Feed', shortLabel: 'Events', icon: Radio },
      { id: 'twin', label: '3D Digital Twin', shortLabel: '3D Twin', icon: Compass },
      { id: 'missions', label: 'Robot Mission Control', shortLabel: 'Missions', icon: Bot },
    ],
  },
  {
    label: 'Intelligence & Impact',
    items: [
      { id: 'knowledge', label: 'Knowledge Intelligence', shortLabel: 'Knowledge', icon: BookOpen },
      { id: 'optimization', label: 'Optimization Laboratory', shortLabel: 'Optimize', icon: Sliders },
      { id: 'analytics', label: 'Analytics & Business Impact', shortLabel: 'Analytics', icon: BarChart3 },
    ],
  },
];

const ROLE_PRESETS: Record<UserRole, { actor: string; label: string }> = {
  OPERATOR: { actor: 'Marcus Chen', label: 'Operator' },
  SUPERVISOR: { actor: 'Elena Rostova', label: 'Supervisor' },
  ADMIN: { actor: 'Soren Lindqvist', label: 'Admin' },
};

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('command');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>('');
  const [bundle, setBundle] = useState<WarehouseDetailBundle | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Operator session (Bearer token kept strictly in JS memory inside apiClient)
  const [activeRole, setActiveRole] = useState<UserRole>('SUPERVISOR');
  const [actorName, setActorName] = useState<string>('Elena Rostova');
  const [authMode, setAuthMode] = useState<'DEMO_SESSION' | 'PASSCODE_VERIFIED'>('DEMO_SESSION');
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const [rolePasscode, setRolePasscode] = useState('');
  const [roleSwitchErr, setRoleSwitchErr] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<RealtimeConnectionState>('DISCONNECTED');

  // Selected finding synced by ID so drawer refreshes cleanly after review updates
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [focusedBinId, setFocusedBinId] = useState<string | null>(null);
  const [twinNavVersion, setTwinNavVersion] = useState(0);
  const [pendingShuttleJobs, setPendingShuttleJobs] = useState<PutawayJobRequest[]>([]);

  // Global search & notifications popovers
  const [globalSearch, setGlobalSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 4500);
  }, []);

  const establishSession = useCallback(async (role: UserRole, passcode?: string) => {
    setRoleSwitchErr(null);
    const preset = ROLE_PRESETS[role];
    const res = await api.createSession(preset.actor, role, passcode);
    setAuthToken(res.token);
    setActiveRole(res.role);
    setActorName(res.actor);
    setAuthMode(res.authMode);
    realtimeClient.refreshAuth();
    return res;
  }, []);

  const loadWarehouseData = useCallback(async (warehouseId: string) => {
    const [detail, status] = await Promise.all([
      api.getWarehouseBundle(warehouseId),
      api.getSystemStatus(),
    ]);
    setBundle(detail);
    setSystemStatus(status);
  }, []);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      try {
        await establishSession('SUPERVISOR');
      } catch {
        await establishSession('OPERATOR');
      }
      const whList = await api.listWarehouses();
      setWarehouses(whList);
      const initialWh = whList.find((w) => w.code === 'RIX-DEMO') ?? whList[0];
      if (!initialWh) {
        throw new Error('No warehouses available in database.');
      }
      setSelectedWarehouseId(initialWh.id);
      await loadWarehouseData(initialWh.id);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to connect to WARETRACE API.');
    } finally {
      setLoading(false);
    }
  }, [establishSession, loadWarehouseData]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Live WebSocket subscription to Django Channels per active warehouse
  useEffect(() => {
    if (!selectedWarehouseId) return;
    const unsubStatus = realtimeClient.onStatus(setWsStatus);
    let refreshTimer: number | null = null;

    const scheduleBundleRefresh = () => {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        loadWarehouseData(selectedWarehouseId).catch(() => {});
      }, 180);
    };

    const unsubMessages = realtimeClient.onMessage((msg) => {
      if (msg.type === 'system.event' && msg.event) {
        setBundle((prev) => {
          if (!prev) return prev;
          if (msg.event.warehouseId && msg.event.warehouseId !== prev.warehouse.id) return prev;
          if (prev.recentEvents.some((e) => e.id === msg.event.id)) return prev;
          return {
            ...prev,
            recentEvents: [msg.event, ...prev.recentEvents].slice(0, 40),
          };
        });
      } else if (
        msg.type === 'warehouse.updated' ||
        msg.type === 'notification.created' ||
        msg.type === 'notification.acknowledged'
      ) {
        if (!msg.warehouseId || msg.warehouseId === selectedWarehouseId) {
          scheduleBundleRefresh();
        }
      } else if (msg.type === 'demo.reset') {
        setSelectedFindingId(null);
        setFocusedBinId(null);
        scheduleBundleRefresh();
        showToast(msg.message || 'Demo warehouse fixtures restored cleanly.');
      }
    });

    realtimeClient.connect(selectedWarehouseId);
    return () => {
      unsubStatus();
      unsubMessages();
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, [selectedWarehouseId, loadWarehouseData, showToast]);

  useEffect(() => {
    return () => {
      realtimeClient.disconnect();
    };
  }, []);

  // Close search dropdown on outside click
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, []);

  const handleRefresh = useCallback(async () => {
    if (!selectedWarehouseId) return;
    await loadWarehouseData(selectedWarehouseId);
  }, [loadWarehouseData, selectedWarehouseId]);

  const handleWarehouseChange = async (newWarehouseId: string) => {
    setSelectedWarehouseId(newWarehouseId);
    setSelectedFindingId(null);
    setFocusedBinId(null);
    setLoading(true);
    setLoadError(null);
    try {
      await loadWarehouseData(newWarehouseId);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load warehouse bundle.');
    } finally {
      setLoading(false);
    }
  };

  const handleSwitchRole = async (nextRole: UserRole) => {
    try {
      const res = await establishSession(nextRole, rolePasscode.trim() || undefined);
      setRoleMenuOpen(false);
      setRolePasscode('');
      if (selectedWarehouseId) {
        await loadWarehouseData(selectedWarehouseId);
      }
      showToast(`Active session switched to ${res.actor} (${res.role} · ${res.authMode}).`);
    } catch (err) {
      setRoleSwitchErr(err instanceof Error ? err.message : 'Role switch failed.');
    }
  };

  const handleResetDemo = async () => {
    setResetting(true);
    try {
      if (activeRole === 'OPERATOR') {
        await establishSession('SUPERVISOR');
      }
      const res = await api.resetDemo();
      setResetConfirmOpen(false);
      setSelectedFindingId(null);
      setFocusedBinId(null);
      const whList = await api.listWarehouses();
      setWarehouses(whList);
      const targetWh = whList.find((w) => w.code === 'RIX-DEMO') ?? whList[0];
      if (targetWh) {
        setSelectedWarehouseId(targetWh.id);
        await loadWarehouseData(targetWh.id);
      }
      showToast(res.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Demo reset failed.');
    } finally {
      setResetting(false);
    }
  };

  const handleAcknowledgeNotification = async (notificationId: string) => {
    try {
      await api.acknowledgeNotification(notificationId);
      await handleRefresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not acknowledge notification.');
    }
  };

  const handleInspectBinInTwin = (binId: string) => {
    setFocusedBinId(binId);
    setTwinNavVersion((v) => v + 1);
    setActiveSection('twin');
  };

  const handleDispatchAmrToBin = (binId: string) => {
    setFocusedBinId(binId);
    setTwinNavVersion((v) => v + 1);
    setActiveSection('missions');
  };

  const handleLaunchSignatureScenario = () => {
    const a01 = bundle?.bins.find((b) => b.code === 'A-01') ?? bundle?.bins[0];
    if (a01) {
      setFocusedBinId(a01.id);
    }
    setTwinNavVersion((v) => v + 1);
    setActiveSection('missions');
  };

  const handleQueueShuttleJob = useCallback((job: PutawayJobRequest, navigateToTwin = false) => {
    setPendingShuttleJobs((prev) => [...prev, job]);
    if (job.targetBinId) {
      setFocusedBinId(job.targetBinId);
    }
    if (navigateToTwin) {
      setActiveSection('twin');
    }
  }, []);

  const handleConsumeShuttleJobs = useCallback((warehouseId: string): PutawayJobRequest[] => {
    let matched: PutawayJobRequest[] = [];
    setPendingShuttleJobs((prev) => {
      matched = prev.filter((j) => j.warehouseId === warehouseId);
      return prev.filter((j) => j.warehouseId !== warehouseId);
    });
    return matched;
  }, []);

  const selectedFinding: AuditFinding | null = useMemo(() => {
    if (!selectedFindingId || !bundle) return null;
    return bundle.findings.find((f) => f.id === selectedFindingId) ?? null;
  }, [bundle, selectedFindingId]);

  const unacknowledgedCount = useMemo(() => {
    if (!bundle) return 0;
    return bundle.notifications.filter((n) => !n.acknowledged).length;
  }, [bundle]);

  const activeSectionMeta = useMemo(() => {
    for (const grp of NAV_GROUPS) {
      const hit = grp.items.find((i) => i.id === activeSection);
      if (hit) return { group: grp.label, item: hit };
    }
    return { group: 'Operations', item: NAV_GROUPS[0].items[0] };
  }, [activeSection]);

  // Global search results across bins, SKUs, HUs, findings
  const searchResults = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q || !bundle) return null;
    const bins = bundle.bins
      .filter((b) => b.code.toLowerCase().includes(q) || b.aisle.toLowerCase().includes(q))
      .slice(0, 4);
    const skus = bundle.skus
      .filter((s) => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
      .slice(0, 4);
    const hus = bundle.handlingUnits
      .filter(
        (h) =>
          h.huCode.toLowerCase().includes(q) ||
          h.barcode.toLowerCase().includes(q) ||
          h.lotNumber.toLowerCase().includes(q),
      )
      .slice(0, 4);
    const findings = bundle.findings
      .filter(
        (f) =>
          f.binCode.toLowerCase().includes(q) ||
          f.skuCode.toLowerCase().includes(q) ||
          f.findingType.toLowerCase().includes(q),
      )
      .slice(0, 4);
    const total = bins.length + skus.length + hus.length + findings.length;
    return { bins, skus, hus, findings, total };
  }, [globalSearch, bundle]);

  const renderSidebarNav = (isMobile = false) => (
    <div className="flex flex-col h-full bg-[#111824] border-r border-[#233044]">
      <div className="h-14 px-4 flex items-center justify-between border-b border-[#233044] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded bg-[#0EA5A4]/15 border border-[#0EA5A4]/40 flex items-center justify-center shrink-0">
            <span className="font-mono text-xs font-bold text-[#14B8A6] tracking-tighter">WT</span>
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white tracking-wide leading-tight">WARETRACE</div>
            <div className="text-[10px] text-slate-400 truncate">Warehouse Intelligence</div>
          </div>
        </div>
        {isMobile && (
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation"
            className="p-1.5 rounded text-slate-400 hover:text-white hover:bg-[#182232]"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <nav aria-label="Primary sections" className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="px-2.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {group.label}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                const openCount =
                  item.id === 'audits' && bundle
                    ? bundle.findings.filter(
                        (f) =>
                          (f.state === 'OPEN' || f.state === 'IN_REVIEW' || f.state === 'ESCALATED') &&
                          f.findingType !== 'INCOMPLETE_COVERAGE',
                      ).length
                    : 0;

                const eventCount =
                  item.id === 'events' && bundle ? (bundle.recentEvents?.length ?? 0) : 0;

                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSection(item.id);
                        if (isMobile) setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded text-xs font-medium transition-all duration-150 whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#0EA5A4]/15 text-[#14B8A6] border border-[#0EA5A4]/35'
                          : 'text-slate-300 hover:bg-[#182232] hover:text-white border border-transparent'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0 truncate">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {openCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 font-mono text-[10px] tabular-nums shrink-0">
                          {openCount}
                        </span>
                      )}
                      {openCount === 0 && eventCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-[#0EA5A4]/15 text-teal-300 font-mono text-[10px] tabular-nums shrink-0">
                          {eventCount}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="p-3 border-t border-[#233044] space-y-2.5 shrink-0">
        <div className="px-2.5 py-2 rounded bg-[#0B111A] border border-[#1E2A3C] text-[11px] text-slate-400 leading-relaxed">
          <div className="font-mono text-[10px] uppercase tracking-wider text-slate-300 mb-0.5">
            Governance Guardrail
          </div>
          Observations never auto-mutate expected inventory.
        </div>

        {!resetConfirmOpen ? (
          <button
            type="button"
            onClick={() => setResetConfirmOpen(true)}
            className="w-full px-2.5 py-1.5 rounded bg-[#182232] hover:bg-[#1E2A3C] border border-[#233044] text-xs text-slate-300 flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Demo Fixtures
          </button>
        ) : (
          <div className="p-2 rounded bg-[#0B111A] border border-amber-500/40 space-y-2">
            <div className="text-[11px] text-amber-200">
              Restore RIX-DEMO &amp; HEL-HUB to deterministic baseline?
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={resetting}
                onClick={handleResetDemo}
                className="flex-1 px-2 py-1 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-slate-950 font-semibold text-xs whitespace-nowrap"
              >
                {resetting ? 'Resetting…' : 'Confirm Reset'}
              </button>
              <button
                type="button"
                onClick={() => setResetConfirmOpen(false)}
                className="px-2 py-1 rounded bg-[#182232] text-slate-300 text-xs whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0B111A] text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {renderSidebarNav(false)}
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 h-full shrink-0">{renderSidebarNav(true)}</div>
          <button
            type="button"
            aria-label="Dismiss navigation backdrop"
            className="flex-1 bg-slate-950/75"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Utility Header */}
        <header className="sticky top-0 z-30 h-14 bg-[#111824] border-b border-[#233044] px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-3 min-w-0">
          <div className="flex items-center gap-2 min-w-0 shrink">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-1.5 rounded bg-[#182232] border border-[#233044] text-slate-300 hover:text-white shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>

            {/* Breadcrumbs */}
            <div className="hidden md:flex items-center gap-1.5 text-xs text-slate-400 whitespace-nowrap shrink-0">
              <span className="hidden 2xl:inline text-slate-500">{activeSectionMeta.group}</span>
              <ChevronRight className="hidden 2xl:inline w-3.5 h-3.5 text-slate-600 shrink-0" />
              <span className="text-white font-medium">{activeSectionMeta.item.label}</span>
            </div>

            {/* Warehouse Selector */}
            <div className="flex items-center min-w-0 shrink">
              <label htmlFor="warehouse-selector" className="sr-only">
                Active Warehouse
              </label>
              <select
                id="warehouse-selector"
                value={selectedWarehouseId}
                onChange={(e) => handleWarehouseChange(e.target.value)}
                className="w-full max-w-[132px] sm:max-w-[185px] lg:max-w-[205px] px-2 py-1.5 rounded bg-[#0B111A] border border-[#233044] text-xs font-mono text-white focus:border-[#0EA5A4] focus:outline-none truncate"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Global Search */}
          <div ref={searchContainerRef} className="relative flex-1 min-w-[180px] max-w-xs hidden sm:block">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5 pointer-events-none" />
            <input
              type="search"
              value={globalSearch}
              onFocus={() => setSearchFocused(true)}
              onChange={(e) => {
                setGlobalSearch(e.target.value);
                setSearchFocused(true);
              }}
              aria-label="Search bins, SKUs, handling units, or findings"
              placeholder="Search bins, SKUs, HUs, findings..."
              className="w-full pl-8 pr-3 py-1.5 rounded bg-[#0B111A] border border-[#233044] text-xs text-slate-100 placeholder:text-slate-500 focus:border-[#0EA5A4] focus:outline-none"
            />
            {searchFocused && searchResults && (
              <div className="absolute left-0 right-0 mt-1 rounded bg-[#111824] border border-[#233044] shadow-xl p-2 z-50 max-h-80 overflow-y-auto space-y-2">
                {searchResults.total === 0 ? (
                  <div className="px-2 py-3 text-xs text-slate-400">
                    No matching bins, SKUs, handling units, or findings in {bundle?.warehouse.code}.
                  </div>
                ) : (
                  <>
                    {searchResults.bins.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[10px] font-mono uppercase text-slate-500">Bins</div>
                        {searchResults.bins.map((b) => (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() => {
                              handleInspectBinInTwin(b.id);
                              setSearchFocused(false);
                              setGlobalSearch('');
                            }}
                            className="w-full text-left px-2 py-1.5 rounded hover:bg-[#182232] text-xs flex items-center justify-between"
                          >
                            <span className="font-mono text-white">{b.code}</span>
                            <span className="text-[11px] text-slate-400">Aisle {b.aisle} · L{b.level}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {searchResults.findings.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[10px] font-mono uppercase text-slate-500">Findings</div>
                        {searchResults.findings.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => {
                              setSelectedFindingId(f.id);
                              setSearchFocused(false);
                              setGlobalSearch('');
                            }}
                            className="w-full text-left px-2 py-1.5 rounded hover:bg-[#182232] text-xs flex items-center justify-between"
                          >
                            <span className="font-mono text-red-300">
                              {f.binCode} · {f.skuCode}
                            </span>
                            <span className="text-[11px] text-slate-400">
                              {f.findingType} ({f.discrepancy !== null ? (f.discrepancy > 0 ? `+${f.discrepancy}` : f.discrepancy) : 'N/A'})
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    {searchResults.skus.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[10px] font-mono uppercase text-slate-500">SKUs</div>
                        {searchResults.skus.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              setActiveSection('inventory');
                              setSearchFocused(false);
                              setGlobalSearch('');
                            }}
                            className="w-full text-left px-2 py-1.5 rounded hover:bg-[#182232] text-xs flex items-center justify-between"
                          >
                            <span className="font-mono text-[#14B8A6]">{s.code}</span>
                            <span className="text-[11px] text-slate-300 truncate ml-2">{s.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {searchResults.hus.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[10px] font-mono uppercase text-slate-500">Handling Units</div>
                        {searchResults.hus.map((h) => (
                          <button
                            key={h.id}
                            type="button"
                            onClick={() => {
                              setActiveSection('receiving');
                              setSearchFocused(false);
                              setGlobalSearch('');
                            }}
                            className="w-full text-left px-2 py-1.5 rounded hover:bg-[#182232] text-xs flex items-center justify-between"
                          >
                            <span className="font-mono text-white">{h.huCode}</span>
                            <span className="text-[11px] text-slate-400">{h.status}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Right Controls: System Status, Notifications, Role Switcher */}
          <div className="flex items-center gap-2 shrink-0">
            <div
              title={`Realtime WebSocket: ${wsStatus}`}
              className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#0B111A] border border-[#233044] text-[11px] font-mono text-slate-300 whitespace-nowrap"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  wsStatus === 'CONNECTED'
                    ? 'bg-emerald-400 animate-pulse'
                    : wsStatus === 'RECONNECTING' || wsStatus === 'CONNECTING'
                      ? 'bg-amber-400'
                      : 'bg-slate-500'
                }`}
              />
              <span>
                {wsStatus === 'CONNECTED' ? 'WS: Live' : wsStatus === 'RECONNECTING' ? 'WS: Retry' : 'WS: Sync'}
              </span>
            </div>
            {systemStatus && (
              <div
                title={`DB ${systemStatus.database} · ${systemStatus.migrationsApplied.length} migrations · RAG ${systemStatus.ragProvider}`}
                className="hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#0B111A] border border-[#233044] text-[11px] font-mono text-slate-300 whitespace-nowrap"
              >
                <Activity className="w-3.5 h-3.5 text-[#14B8A6]" />
                <span>
                  {systemStatus.database === 'SUPABASE_POSTGRES_CONNECTED'
                    ? 'Supabase DB'
                    : systemStatus.database === 'POSTGRES_CONNECTED'
                      ? 'Postgres DB'
                      : 'Local DB'}
                  {' · '}
                  {systemStatus.ragProvider === 'GEMINI_CONFIGURED'
                    ? systemStatus.llmModel
                    : 'Offline RAG'}
                </span>
              </div>
            )}

            {/* Notifications Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o);
                  setRoleMenuOpen(false);
                }}
                aria-label="Notifications"
                className="relative p-2 rounded bg-[#0B111A] border border-[#233044] text-slate-300 hover:text-white hover:border-[#334663]"
              >
                <Bell className="w-4 h-4" />
                {unacknowledgedCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-[10px] font-mono font-bold text-white flex items-center justify-center tabular-nums">
                    {unacknowledgedCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 rounded bg-[#111824] border border-[#233044] shadow-2xl z-50 overflow-hidden">
                  <div className="px-3 py-2.5 border-b border-[#233044] flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">Operational Notifications</span>
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="text-slate-400 hover:text-white"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-[#1E2A3C]">
                    {bundle && bundle.notifications.length > 0 ? (
                      bundle.notifications.slice(0, 12).map((n) => (
                        <div key={n.id} className="p-3 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <span
                              className={`text-xs font-semibold ${
                                n.severity === 'CRITICAL'
                                  ? 'text-red-300'
                                  : n.severity === 'HIGH' || n.severity === 'MEDIUM'
                                    ? 'text-amber-300'
                                    : 'text-slate-200'
                              }`}
                            >
                              {n.title}
                            </span>
                            {!n.acknowledged ? (
                              <button
                                type="button"
                                onClick={() => handleAcknowledgeNotification(n.id)}
                                className="px-2 py-0.5 rounded bg-[#182232] hover:bg-[#1E2A3C] border border-[#233044] text-[10px] text-slate-200 whitespace-nowrap shrink-0"
                              >
                                Ack
                              </button>
                            ) : (
                              <span className="text-[10px] font-mono text-slate-500 flex items-center gap-0.5 shrink-0">
                                <Check className="w-3 h-3" /> Ack
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400 leading-relaxed">{n.message}</p>
                        </div>
                      ))
                    ) : (
                      <div className="p-4 text-xs text-slate-500">No notifications recorded.</div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Operator Role Switcher */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setRoleMenuOpen((o) => !o);
                  setNotifOpen(false);
                }}
                className="px-2.5 py-1.5 rounded bg-[#0B111A] border border-[#233044] hover:border-[#334663] text-xs flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <UserCheck className="w-3.5 h-3.5 text-[#14B8A6]" />
                <span className="hidden sm:inline text-slate-200 font-medium">{actorName}</span>
                <span className="px-1.5 py-0.5 rounded bg-[#182232] text-[10px] font-mono text-[#14B8A6]">
                  {activeRole}
                </span>
              </button>

              {roleMenuOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded bg-[#111824] border border-[#233044] shadow-2xl p-3 z-50 space-y-2.5">
                  <div>
                    <div className="text-xs font-semibold text-white">Operator Role &amp; RBAC Session</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Session Mode: <span className="font-mono text-slate-200">{authMode}</span>
                    </div>
                  </div>
                  <div className="space-y-1">
                    {(['OPERATOR', 'SUPERVISOR', 'ADMIN'] as UserRole[]).map((role) => (
                      <button
                        key={role}
                        type="button"
                        onClick={() => handleSwitchRole(role)}
                        className={`w-full text-left px-2.5 py-2 rounded text-xs border transition-colors ${
                          activeRole === role
                            ? 'bg-[#0EA5A4]/15 border-[#0EA5A4]/50 text-white'
                            : 'bg-[#0B111A] border-[#1E2A3C] text-slate-300 hover:bg-[#182232]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-medium">{ROLE_PRESETS[role].actor}</span>
                          <span className="font-mono text-[10px] text-[#14B8A6]">{role}</span>
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          {role === 'OPERATOR'
                            ? 'Scans, counts, missions, escalate only (cannot close findings)'
                            : role === 'SUPERVISOR'
                              ? 'Full audit reviews, approvals, scenario sign-off, demo reset'
                              : 'System governance, supervisor actions, inventory baseline authority'}
                        </div>
                      </button>
                    ))}
                  </div>
                  {roleSwitchErr && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] text-red-300 bg-red-950/40 border border-red-500/40 rounded p-2">
                        {roleSwitchErr}
                      </div>
                      <input
                        type="password"
                        value={rolePasscode}
                        onChange={(e) => setRolePasscode(e.target.value)}
                        placeholder="Supervisor passcode (if configured)"
                        className="w-full px-2 py-1 rounded bg-[#0B111A] border border-[#233044] text-xs font-mono text-white"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Transient Operational Notification Toast */}
        <AnimatePresence>
          {toastMsg && (
            <motion.div
              key="global-toast"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.16 }}
              className="mx-4 mt-3 px-3.5 py-2 rounded bg-[#0EA5A4]/15 border border-[#0EA5A4]/40 text-xs text-teal-100 flex items-center justify-between gap-3"
            >
              <span>{toastMsg}</span>
              <button
                type="button"
                onClick={() => setToastMsg(null)}
                className="text-teal-300 hover:text-white shrink-0 cursor-pointer"
                aria-label="Dismiss notification"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Active Workspace Main Panel */}
        <main className="flex-1 p-4 lg:p-6 max-w-[1600px] w-full mx-auto">
          {loading ? (
            <div className="h-[60vh] flex flex-col items-center justify-center gap-3 text-slate-400">
              <RefreshCw className="w-6 h-6 animate-spin text-[#14B8A6]" />
              <div className="text-sm font-medium text-slate-200">
                Loading WARETRACE warehouse state...
              </div>
              <div className="text-xs text-slate-500">
                Hydrating persisted inventory, audit findings, topology, and mission records
              </div>
            </div>
          ) : loadError || !bundle ? (
            <div className="max-w-lg mx-auto mt-16 p-6 rounded bg-[#111824] border border-red-500/40 space-y-3">
              <div className="text-sm font-semibold text-red-300">Unable to load warehouse workspace</div>
              <p className="text-xs text-slate-300">{loadError || 'No warehouse bundle returned.'}</p>
              <button
                type="button"
                onClick={bootstrap}
                className="px-3 py-1.5 rounded bg-[#0EA5A4] hover:bg-[#14B8A6] text-slate-950 font-semibold text-xs whitespace-nowrap"
              >
                Retry Connection
              </button>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={`${activeSection}-${bundle.warehouse.id}`}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
              >
                {activeSection === 'command' && (
                  <CommandCenterView
                    bundle={bundle}
                    systemStatus={systemStatus}
                    onNavigate={setActiveSection}
                    onSelectFinding={(f) => setSelectedFindingId(f.id)}
                    onLaunchSignatureScenario={handleLaunchSignatureScenario}
                  />
                )}

                {activeSection === 'inventory' && (
                  <InventoryView
                    bundle={bundle}
                    onInspectBinInTwin={handleInspectBinInTwin}
                    onRefresh={handleRefresh}
                    onQueueShuttleJob={handleQueueShuttleJob}
                  />
                )}

                {(activeSection === 'receiving' || activeSection === 'inspection') && (
                  <ReceivingInspectionView
                    mode={activeSection}
                    bundle={bundle}
                    onRefresh={handleRefresh}
                    onQueueShuttleJob={handleQueueShuttleJob}
                    onNavigateToTwin={() => setActiveSection('twin')}
                  />
                )}

                {activeSection === 'audits' && (
                  <AuditCenterView
                    bundle={bundle}
                    onRefresh={handleRefresh}
                    onSelectFinding={(f) => setSelectedFindingId(f.id)}
                  />
                )}

                {activeSection === 'events' && <LiveEventsView bundle={bundle} wsStatus={wsStatus} />}

                {(activeSection === 'twin' || activeSection === 'missions') && (
                  <DigitalTwinMissionView
                    key={`dt-${activeSection}-${bundle.warehouse.id}-${twinNavVersion}`}
                    mode={activeSection}
                    bundle={bundle}
                    actorName={actorName}
                    initialBinId={focusedBinId}
                    pendingShuttleJobs={pendingShuttleJobs}
                    onConsumeShuttleJobs={handleConsumeShuttleJobs}
                    onRefresh={handleRefresh}
                    onSelectFinding={(f) => setSelectedFindingId(f.id)}
                  />
                )}

                {activeSection === 'knowledge' && <KnowledgeView />}

                {activeSection === 'optimization' && (
                  <OptimizationView
                    bundle={bundle}
                    activeRole={activeRole}
                    onDispatchAmrToBin={handleDispatchAmrToBin}
                  />
                )}

                {activeSection === 'analytics' && <AnalyticsView bundle={bundle} />}
              </motion.div>
            </AnimatePresence>
          )}
        </main>
      </div>

      {/* Global Supervisor Finding Review & SOP Explanation Drawer */}
      <FindingReviewDrawer
        finding={selectedFinding}
        activeRole={activeRole}
        onClose={() => setSelectedFindingId(null)}
        onUpdated={handleRefresh}
      />
    </div>
  );
}
