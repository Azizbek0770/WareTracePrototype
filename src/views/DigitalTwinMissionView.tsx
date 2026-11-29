import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Bot,
  CheckCircle2,
  FastForward,
  Home,
  PackagePlus,
  Pause,
  Play,
  RotateCcw,
  Route,
  Send,
  Square,
  Target,
  Truck,
} from 'lucide-react';
import type { AuditFinding, WarehouseDetailBundle } from '../domain/types';
import {
  assignMissionToAmr,
  cancelAmrMission,
  commandReturnToDock,
  createInitialAmrState,
  pauseAmrMission,
  resetAmrToDock,
  resumeAmrMission,
  startAmrMission,
  stepAmrSimulation,
  type AmrRuntimeState,
} from '../domain/amrStateMachine';
import {
  completeActiveShuttleJobInstantly,
  createInitialShuttleState,
  enqueuePutawayJob,
  resetShuttleToPickupDock,
  stepShuttleSimulation,
  syncStagedConveyorCount,
  type PutawayJobRequest,
  type PutawayShuttleState,
} from '../domain/putawayShuttleMachine';
import { buildOccupancyGrid, findAStarPath } from '../domain/pathfinding';
import {
  WarehouseTwin3D,
  type CameraPreset,
  type TwinOverlayMode,
} from '../components/WarehouseTwin3D';
import { PageGuideStrip } from '../components/PageGuideStrip';
import { api } from '../lib/apiClient';
import { realtimeClient } from '../lib/realtimeClient';

interface DigitalTwinMissionViewProps {
  mode: 'twin' | 'missions';
  bundle: WarehouseDetailBundle;
  actorName: string;
  initialBinId?: string | null;
  pendingShuttleJobs?: PutawayJobRequest[];
  onConsumeShuttleJobs?: (warehouseId: string) => PutawayJobRequest[];
  onRefresh: () => Promise<void>;
  onSelectFinding: (finding: AuditFinding) => void;
}

export const DigitalTwinMissionView: React.FC<DigitalTwinMissionViewProps> = ({
  mode,
  bundle,
  actorName,
  initialBinId,
  pendingShuttleJobs = [],
  onConsumeShuttleJobs,
  onRefresh,
  onSelectFinding,
}) => {
  const defaultBin =
    bundle.bins.find((b) => b.id === initialBinId) ??
    bundle.bins.find((b) => b.code === 'A-01') ??
    bundle.bins[0];

  const defaultPutawayBin =
    bundle.bins.find((b) => b.code === 'C-02') ??
    bundle.bins.find((b) => b.code === 'B-02') ??
    bundle.bins.find((b) => b.zoneType === 'STORAGE' && b.code !== 'A-01') ??
    bundle.bins[0];

  const [selectedBinId, setSelectedBinId] = useState<string | null>(defaultBin?.id ?? null);
  const [overlayMode, setOverlayMode] = useState<TwinOverlayMode>(
    mode === 'missions' ? 'MISSION_ROUTE' : 'INVENTORY',
  );
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('ISOMETRIC');

  // Active simulated audit binding
  const simAudits = bundle.audits.filter((a) => a.mode === 'SIMULATED' && a.status !== 'CLOSED');
  const [activeAuditId, setActiveAuditId] = useState<string>(simAudits[0]?.id ?? '');
  const [targetBinId, setTargetBinId] = useState<string>(defaultBin?.id ?? '');
  const [simObservedQty, setSimObservedQty] = useState<number>(6);

  // AMR-T01 Inspection State Machine
  const [amr, setAmr] = useState<AmrRuntimeState>(() =>
    createInitialAmrState(bundle.warehouse.dockX, bundle.warehouse.dockZ, 'AMR-T01'),
  );
  const amrRef = useRef(amr);
  amrRef.current = amr;

  // Event-driven Conveyor + AMR-S02 Putaway Shuttle State Machine
  const stagedInReceivingCount = useMemo(
    () => bundle.handlingUnits.filter((h) => h.status === 'IN_INSPECTION').length,
    [bundle.handlingUnits],
  );
  const [shuttle, setShuttle] = useState<PutawayShuttleState>(() =>
    createInitialShuttleState(bundle.warehouse, bundle.zones, stagedInReceivingCount),
  );

  // Putaway / Relocation form state inside 3D Twin
  const [transferTab, setTransferTab] = useState<'PUTAWAY' | 'RELOCATE'>('PUTAWAY');
  const [putawaySkuId, setPutawaySkuId] = useState<string>(bundle.skus[0]?.id ?? '');
  const [putawayQty, setPutawayQty] = useState<number>(4);
  const [putawayTargetBinId, setPutawayTargetBinId] = useState<string>(defaultPutawayBin?.id ?? '');
  const [relocateHuId, setRelocateHuId] = useState<string>(
    bundle.handlingUnits.find((h) => h.status === 'IN_INSPECTION')?.id ??
      bundle.handlingUnits.find((h) => h.binCode !== 'A-01')?.id ??
      bundle.handlingUnits[0]?.id ??
      '',
  );

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Reset AMR dock & Putaway Shuttle when switching warehouse
  useEffect(() => {
    const defBin = bundle.bins.find((b) => b.code === 'A-01') ?? bundle.bins[0];
    const defPut =
      bundle.bins.find((b) => b.code === 'C-02') ??
      bundle.bins.find((b) => b.zoneType === 'STORAGE' && b.code !== 'A-01') ??
      bundle.bins[0];
    setSelectedBinId(initialBinId ?? defBin?.id ?? null);
    setTargetBinId(initialBinId ?? defBin?.id ?? '');
    setPutawayTargetBinId(defPut?.id ?? '');
    setAmr(createInitialAmrState(bundle.warehouse.dockX, bundle.warehouse.dockZ, 'AMR-T01'));
    setShuttle(createInitialShuttleState(bundle.warehouse, bundle.zones, stagedInReceivingCount));
  }, [bundle.warehouse.id]);

  // Keep stationary conveyor staged count synced with real IN_INSPECTION HUs when idle
  useEffect(() => {
    setShuttle((prev) => syncStagedConveyorCount(prev, stagedInReceivingCount));
  }, [stagedInReceivingCount]);

  // Consume any real Receiving/Inspection/Inventory shuttle jobs triggered from other tabs
  useEffect(() => {
    if (!onConsumeShuttleJobs) return;
    const forThisWh = pendingShuttleJobs.filter((j) => j.warehouseId === bundle.warehouse.id);
    if (forThisWh.length === 0) return;
    const consumed = onConsumeShuttleJobs(bundle.warehouse.id);
    if (consumed.length === 0) return;
    setShuttle((prev) => {
      let next = prev;
      for (const job of consumed) {
        next = enqueuePutawayJob(next, job, bundle.warehouse, bundle.racks);
      }
      return next;
    });
    const first = consumed[0];
    if (first.targetBinId) {
      setSelectedBinId(first.targetBinId);
    }
    setStatusMsg(
      first.mode === 'RECEIVE_ONLY'
        ? `Receiving conveyor feeding ${first.huCode} (${first.skuCode} ×${first.quantity}) to Z-RCV inspection stop.`
        : `AMR-S02 dispatched for ${first.huCode} (${first.skuCode} ×${first.quantity}) → Bin ${first.targetBinCode} (${first.targetAisle ?? ''}).`,
    );
  }, [pendingShuttleJobs, bundle.warehouse, bundle.racks, onConsumeShuttleJobs]);

  useEffect(() => {
    if (initialBinId) {
      setSelectedBinId(initialBinId);
      setTargetBinId(initialBinId);
    }
  }, [initialBinId]);

  useEffect(() => {
    const firstSim = bundle.audits.find((a) => a.mode === 'SIMULATED' && a.status !== 'CLOSED');
    if (!activeAuditId && firstSim) {
      setActiveAuditId(firstSim.id);
    }
  }, [bundle.audits, activeAuditId]);

  // Adjust default simulated observation count when selecting target bin (for A-01: 6 vs 8 expected!)
  useEffect(() => {
    const inv = bundle.inventory.find((r) => r.binId === targetBinId);
    if (inv) {
      if (inv.binCode === 'A-01' && inv.skuCode === 'SKU-001' && inv.expectedQuantity === 8) {
        setSimObservedQty(6);
      } else {
        setSimObservedQty(Math.max(0, inv.expectedQuantity - 2));
      }
    }
  }, [targetBinId, bundle.inventory]);

  // Deterministic AMR kinematic ticker (~10Hz state updates — smooth without saturating React)
  useEffect(() => {
    const activeStates = new Set([
      'NAVIGATING',
      'ALIGNING',
      'MAST_EXTENDING',
      'SCANNING',
      'RETURNING',
    ]);
    if (!activeStates.has(amr.state)) return;

    const timer = window.setInterval(() => {
      setAmr((prev) => stepAmrSimulation(prev, 0.14, bundle.warehouse.id, actorName));
    }, 110);

    return () => window.clearInterval(timer);
  }, [amr.state, bundle.warehouse.id, actorName]);

  // Event-driven Conveyor + AMR-S02 Putaway Shuttle kinematic ticker (runs ONLY while a real job is active!)
  useEffect(() => {
    if (shuttle.phase === 'IDLE') return;
    const timer = window.setInterval(() => {
      setShuttle((prev) => stepShuttleSimulation(prev, 0.14, bundle.warehouse, bundle.racks));
    }, 100);
    return () => window.clearInterval(timer);
  }, [shuttle.phase, bundle.warehouse, bundle.racks]);

  // Persist AMR mission state transitions & publish real-time WebSocket telemetry
  useEffect(() => {
    if (amr.state !== 'IDLE') {
      realtimeClient.sendJson({
        type: 'amr.telemetry.publish',
        warehouseId: bundle.warehouse.id,
        data: {
          robotId: amr.robotId,
          state: amr.state,
          x: amr.x,
          z: amr.z,
          mastHeightMeters: amr.mastHeightMeters,
        },
      });
    }
  }, [bundle.warehouse.id, amr.robotId, amr.state, amr.x, amr.z, amr.mastHeightMeters]);

  useEffect(() => {
    if (!amr.missionId) return;
    if (amr.state === 'OBSERVATION_READY' || amr.state === 'COMPLETED' || amr.state === 'CANCELLED') {
      api
        .updateMission(amr.missionId, {
          state: amr.state,
          travelDistanceMeters: amr.traveledDistanceMeters,
          elapsedSeconds: amr.elapsedSeconds,
          mastHeightMeters: amr.mastHeightMeters,
          simulatedObservation: amr.observation,
        })
        .catch(() => {
          // Telemetry persistence errors do not block simulation view
        });
    }
  }, [amr.state, amr.missionId]);

  const handleEnsureSimAudit = async (): Promise<string> => {
    if (activeAuditId && bundle.audits.some((a) => a.id === activeAuditId && a.status !== 'CLOSED')) {
      return activeAuditId;
    }
    const targetBin = bundle.bins.find((b) => b.id === targetBinId);
    const created = await api.createAudit({
      warehouseId: bundle.warehouse.id,
      mode: 'SIMULATED',
      scopeBinIds: targetBin ? [targetBin.id] : [],
      notes: `Simulated AMR audit targeting ${targetBin?.code ?? 'selected bin'}`,
    });
    setActiveAuditId(created.id);
    await onRefresh();
    return created.id;
  };

  const handleAssignMission = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    const bin = bundle.bins.find((b) => b.id === targetBinId);
    if (!bin) {
      setErrorMsg('Select a valid target bin before assigning mission.');
      return;
    }
    const inv = bundle.inventory.find((r) => r.binId === bin.id);
    const sku = inv
      ? bundle.skus.find((s) => s.id === inv.skuId)
      : bundle.skus[0];
    if (!sku) {
      setErrorMsg('No SKU found for target bin.');
      return;
    }
    const hu = bundle.handlingUnits.find((h) => h.binId === bin.id) ?? null;

    setBusy(true);
    try {
      const auditId = await handleEnsureSimAudit();
      const mission = await api.createMission({
        warehouseId: bundle.warehouse.id,
        auditId,
        targetBinId: bin.id,
        robotId: 'AMR-T01',
        startX: amr.x,
        startZ: amr.z,
      });

      const assigned = assignMissionToAmr(amrRef.current, {
        missionId: mission.id,
        missionCode: mission.code,
        auditId,
        targetBinId: bin.id,
        targetBinCode: bin.code,
        targetBinPos: { x: bin.posX, y: bin.posY, z: bin.posZ },
        targetSkuId: sku.id,
        targetSkuCode: sku.code,
        expectedQuantity: inv?.expectedQuantity ?? 0,
        simulatedObservedQuantity: Number(simObservedQty),
        targetHandlingUnitCode: hu?.huCode ?? null,
        waypoints: mission.waypoints,
        plannedDistanceMeters: mission.travelDistanceMeters,
      });
      setAmr(assigned);
      setSelectedBinId(bin.id);
      setOverlayMode('MISSION_ROUTE');
      setStatusMsg(
        `Assigned ${mission.code} to Bin ${bin.code}. A* computed ${mission.waypoints.length} collision-free waypoints (${mission.travelDistanceMeters}m, ${mission.expandedNodes} nodes expanded).`,
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Mission assignment failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleStart = () => {
    setErrorMsg(null);
    setAmr((prev) => startAmrMission(prev));
  };

  const handleStepToObservation = () => {
    setErrorMsg(null);
    setAmr((prev) => {
      let cur = prev.state === 'MISSION_ASSIGNED' ? startAmrMission(prev) : prev;
      for (let i = 0; i < 320 && cur.state !== 'OBSERVATION_READY' && cur.state !== 'ERROR'; i++) {
        cur = stepAmrSimulation(cur, 0.2, bundle.warehouse.id, actorName);
      }
      return cur;
    });
  };

  const handleReturnToDock = () => {
    const grid = buildOccupancyGrid(bundle.warehouse, bundle.racks, 1.0, 0.35);
    const route = findAStarPath(
      grid,
      { x: amr.x, z: amr.z },
      { x: bundle.warehouse.dockX, z: bundle.warehouse.dockZ },
    );
    setAmr((prev) => commandReturnToDock(prev, route.waypoints));
  };

  // Explicit operator-gated submission to POST /api/v1/audits/{audit_id}/observations/events
  const handleSubmitObservation = async () => {
    const obs = amr.observation;
    if (!obs) return;
    if (obs.submitted) {
      setErrorMsg('This simulated observation event has already been submitted (duplicate blocked).');
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const auditId = amr.auditId || (await handleEnsureSimAudit());
      const res = await api.submitObservationEvent(auditId, {
        source: 'SIMULATED_AMR',
        event_id: obs.eventId,
        device_id: obs.deviceId,
        timestamp: obs.timestamp,
        bin_id: obs.binId,
        sku_id: obs.skuId,
        observed_quantity: obs.observedQuantity,
        actor: actorName,
        handling_unit_code: obs.handlingUnitCode,
        notes: `Simulated AMR telescopic mast observation at ${obs.mastHeightMeters}m`,
      });

      const updatedObs = { ...obs, submitted: true, submittedAuditId: auditId };
      setAmr((prev) => ({ ...prev, observation: updatedObs }));

      if (amr.missionId) {
        await api.updateMission(amr.missionId, { simulatedObservation: updatedObs });
      }

      setStatusMsg(
        `Submitted ${res.eventId} (${res.source}) to Audit API: observed ${res.observedQuantity} at ${res.binCode}. Expected inventory untouched. Click "Run Reconciliation" to persist discrepancy finding.`,
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit simulated observation.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunReconciliation = async () => {
    const auditId = amr.observation?.submittedAuditId || amr.auditId || activeAuditId;
    if (!auditId) {
      setErrorMsg('No active audit session to reconcile.');
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const res = await api.compareAudit(auditId);
      setOverlayMode('DISCREPANCIES');
      setStatusMsg(
        `Reconciliation complete (${res.reconciliationMs}ms): ${res.shortageCount} shortage(s), ${res.excessCount} excess(es). Affected bin highlighted in 3D twin. Expected stock unchanged.`,
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Reconciliation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDispatchConveyorPutaway = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    const destBin = bundle.bins.find((b) => b.id === putawayTargetBinId);
    if (!destBin) {
      setErrorMsg('Select a valid destination bin for putaway.');
      return;
    }

    setBusy(true);
    try {
      if (transferTab === 'PUTAWAY') {
        const res = await api.executeTransfer(bundle.warehouse.id, {
          mode: 'RECEIVE_AND_PUTAWAY',
          skuId: putawaySkuId,
          quantity: Math.max(1, Number(putawayQty) || 1),
          targetBinId: destBin.id,
        });
        const job: PutawayJobRequest = {
          jobId: `put-${res.handlingUnitId}`,
          warehouseId: bundle.warehouse.id,
          mode: 'PUTAWAY',
          huCode: res.huCode,
          skuCode: res.skuCode,
          quantity: res.quantity,
          targetBinId: destBin.id,
          targetBinCode: destBin.code,
          targetAisle: destBin.aisle,
          targetBinPos: { x: destBin.posX, y: destBin.posY, z: destBin.posZ },
          targetStandoff: { x: destBin.standoffX, z: destBin.standoffZ },
        };
        setShuttle((prev) => enqueuePutawayJob(prev, job, bundle.warehouse, bundle.racks));
        setSelectedBinId(destBin.id);
        setStatusMsg(
          `Persisted ${res.huCode} (${res.skuCode} ×${res.quantity}) → Bin ${destBin.code} (${destBin.aisle}). Conveyor feeding carton to AMR-S02 for automated A* aisle putaway.`,
        );
      } else {
        const hu = bundle.handlingUnits.find((h) => h.id === relocateHuId);
        if (!hu) {
          setErrorMsg('Select an existing handling unit to relocate.');
          setBusy(false);
          return;
        }
        const srcBin = hu.binId ? bundle.bins.find((b) => b.id === hu.binId) ?? null : null;
        const res = await api.executeTransfer(bundle.warehouse.id, {
          mode: 'RELOCATE_HU',
          handlingUnitId: hu.id,
          targetBinId: destBin.id,
        });
        const isFromReceiving = !srcBin || srcBin.zoneType === 'RECEIVING';
        const job: PutawayJobRequest = {
          jobId: `rel-${res.handlingUnitId}-${Date.now()}`,
          warehouseId: bundle.warehouse.id,
          mode: isFromReceiving ? 'PUTAWAY' : 'RELOCATE',
          huCode: res.huCode,
          skuCode: res.skuCode,
          quantity: res.quantity,
          targetBinId: destBin.id,
          targetBinCode: destBin.code,
          targetAisle: destBin.aisle,
          targetBinPos: { x: destBin.posX, y: destBin.posY, z: destBin.posZ },
          targetStandoff: { x: destBin.standoffX, z: destBin.standoffZ },
          sourceBinCode: srcBin?.code ?? 'RCV-01',
          sourceBinPos: srcBin ? { x: srcBin.posX, y: srcBin.posY, z: srcBin.posZ } : null,
          sourceStandoff: srcBin && !isFromReceiving ? { x: srcBin.standoffX, z: srcBin.standoffZ } : null,
        };
        setShuttle((prev) => enqueuePutawayJob(prev, job, bundle.warehouse, bundle.racks));
        setSelectedBinId(destBin.id);
        setStatusMsg(
          `Relocated ${res.huCode} (${srcBin?.code ?? 'RCV'} → ${destBin.code} · ${destBin.aisle}). AMR-S02 dispatched along collision-free A* aisle route.`,
        );
      }
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Putaway transfer failed.');
    } finally {
      setBusy(false);
    }
  };

  const selectedBin = bundle.bins.find((b) => b.id === selectedBinId) ?? null;
  const selectedBinInv = bundle.inventory.filter((i) => i.binId === selectedBinId);
  const selectedBinFindings = bundle.findings.filter((f) => f.binId === selectedBinId);

  const quickRoutePresets = [
    { code: 'A-01', label: 'A-01 · Aisle 1', cam: 'AISLE_1' as CameraPreset },
    { code: 'C-02', label: 'C-02 · Aisle 2', cam: 'AISLE_2' as CameraPreset },
    { code: 'F-02', label: 'F-02 · Aisle 3', cam: 'AISLE_3' as CameraPreset },
    { code: 'DSP-01', label: 'DSP-01 · Dispatch', cam: 'ISOMETRIC' as CameraPreset },
    { code: 'QRN-01', label: 'QRN-01 · Quarantine', cam: 'ISOMETRIC' as CameraPreset },
  ]
    .map((p) => {
      const bin = bundle.bins.find((b) => b.code === p.code);
      return bin ? { ...p, binId: bin.id } : null;
    })
    .filter((p): p is { code: string; label: string; cam: CameraPreset; binId: string } => p !== null);

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-4 border-b border-[#233044]">
        <div>
          <div className="text-xs font-mono text-amber-400">
            REAL WAREHOUSE DATA + SIMULATED AMR EXTENSION · {bundle.warehouse.code} ({bundle.warehouse.widthMeters}m × {bundle.warehouse.depthMeters}m)
          </div>
          <h1 className="text-xl font-semibold text-white mt-0.5">
            {mode === 'missions' ? 'Robot Mission Control & 3D Digital Twin' : '3D Warehouse Digital Twin'}
          </h1>
          <p className="text-sm text-slate-400">
            Explore all aisles, click bins to inspect stock, and dispatch AMR-T01 along collision-free A* paths.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleAssignMission}
            disabled={busy}
            className="px-3.5 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Target className="w-3.5 h-3.5" />
            Assign Mission to {bundle.bins.find((b) => b.id === targetBinId)?.code ?? 'Bin'}
          </button>
          <button
            type="button"
            onClick={handleStart}
            disabled={amr.state !== 'MISSION_ASSIGNED'}
            className="px-3 py-2 rounded-md bg-[#1A2332] hover:bg-[#233044] disabled:opacity-40 border border-[#2D3E56] text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Play className="w-3.5 h-3.5 text-teal-400" />
            Start
          </button>
          <button
            type="button"
            onClick={handleStepToObservation}
            disabled={
              amr.state !== 'MISSION_ASSIGNED' &&
              amr.state !== 'NAVIGATING' &&
              amr.state !== 'ALIGNING' &&
              amr.state !== 'MAST_EXTENDING' &&
              amr.state !== 'SCANNING'
            }
            className="px-3 py-2 rounded-md bg-[#1A2332] hover:bg-[#233044] disabled:opacity-40 border border-[#2D3E56] text-xs font-medium text-amber-300 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <FastForward className="w-3.5 h-3.5" />
            Complete Scan
          </button>
        </div>
      </div>

      <PageGuideStrip
        pageTitle="3D Twin & AMR Mission Control"
        summary="Select any bin across Aisles 1–3, assign an A* route, run the telescopic scan, and submit the observation to SAP EWM MFS."
        sapEndpoint="EWM MFS · /SCWM/MFS_TELE"
        steps={[
          {
            label: 'Pick a target bin or Quick Route',
            detail: 'Use Quick Routes below or click any 3D bin mesh to aim AMR-T01 across Aisles 1, 2, or 3.',
          },
          {
            label: 'Assign & run collision-free A* path',
            detail: 'Click Assign Mission to compute the path around racks and bollards, then Start or Complete Scan.',
          },
          {
            label: 'Submit observation & reconcile',
            detail: 'Observations remain operator-gated and emit SAP EWM MFS / Physical Inventory events without altering baseline stock.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'Bin 3D Pose (X, Y, Z)',
            sapObject: '/SCWM/LAGP (X/Y/Z_COORD)',
            direction: 'Inbound → WT',
            notes: 'Drives exact 3D rack levels, aisle clearances, and AMR standoff coordinates',
          },
          {
            waretraceField: 'AMR Mission Waypoints',
            sapObject: 'EWM MFS Telegram (WT)',
            direction: 'Bi-Directional',
            notes: 'Exchanges Warehouse Task (WT) dispatch and resource state with SAP EWM MFS',
          },
          {
            waretraceField: 'Mast Optical Scan',
            sapObject: 'PI Count Event',
            direction: 'Outbound → SAP',
            notes: 'Tagged SIMULATED_AMR or LIVE_AMR with immutable event_id deduplication',
          },
        ]}
        sapSamplePayload={{
          TelegramType: 'EWM_MFS_AMR_SCAN',
          Warehouse: bundle.warehouse.code,
          Resource: amr.robotId,
          StorageBin: bundle.bins.find((b) => b.id === targetBinId)?.code ?? 'A-01',
          MastHeightMeters: Number(amr.mastHeightMeters.toFixed(2)),
          State: amr.state,
        }}
      />

      {quickRoutePresets.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#233044] bg-[#111824] px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-400 shrink-0">
            <Route className="w-3.5 h-3.5 text-teal-400" />
            Quick Route Targets:
          </span>
          {quickRoutePresets.map((preset) => {
            const active = targetBinId === preset.binId;
            return (
              <button
                key={preset.code}
                type="button"
                onClick={() => {
                  setTargetBinId(preset.binId);
                  setSelectedBinId(preset.binId);
                  setOverlayMode('MISSION_ROUTE');
                }}
                className={`px-2.5 py-1 rounded font-mono text-[11px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  active
                    ? 'bg-teal-600 text-white'
                    : 'bg-[#0B111A] border border-[#233044] text-slate-300 hover:border-teal-500/50 hover:text-white'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      )}

      {errorMsg && (
        <div className="p-3 rounded-md bg-red-950/60 border border-red-800/70 text-xs text-red-200">{errorMsg}</div>
      )}
      {statusMsg && (
        <div className="p-3 rounded-md bg-teal-950/50 border border-teal-700/60 text-xs text-teal-200">{statusMsg}</div>
      )}

      {/* 3D Interactive Warehouse Twin Viewport */}
      <WarehouseTwin3D
        warehouse={bundle.warehouse}
        zones={bundle.zones}
        racks={bundle.racks}
        bins={bundle.bins}
        inventory={bundle.inventory}
        findings={bundle.findings}
        selectedBinId={selectedBinId}
        onSelectBin={(id) => {
          setSelectedBinId(id);
          setTargetBinId(id);
        }}
        overlayMode={overlayMode}
        onOverlayChange={setOverlayMode}
        amr={amr}
        shuttle={shuttle}
        cameraPreset={cameraPreset}
        onCameraPresetChange={setCameraPreset}
      />

      {/* Event-Driven Conveyor & Putaway Shuttle (AMR-S02) Control Bar */}
      <section
        data-testid="putaway-shuttle-panel"
        className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-3"
      >
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 pb-2.5 border-b border-[#1E2A3B]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded bg-sky-500/15 border border-sky-500/35 flex items-center justify-center shrink-0">
              <Truck className="w-4 h-4 text-sky-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">
                  Conveyor &amp; Putaway Shuttle (AMR-S02)
                </h2>
                <span
                  data-testid="shuttle-phase-badge"
                  className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                    shuttle.phase === 'IDLE'
                      ? 'bg-[#0B111A] border-[#233044] text-slate-300'
                      : 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                  }`}
                >
                  {shuttle.phase === 'IDLE'
                    ? 'IDLE · PARKED EMPTY AT RECEIVING'
                    : `${shuttle.phase}${shuttle.activeJob?.targetBinCode ? ` → ${shuttle.activeJob.targetBinCode} (${shuttle.activeJob.targetAisle ?? ''})` : ''}`}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Conveyor &amp; shuttle activate strictly when a Handling Unit is received, inspected, added, or relocated — taking the box into the responsible aisle &amp; bin, then parking empty.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setTransferTab('PUTAWAY')}
              className={`px-2.5 py-1.5 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                transferTab === 'PUTAWAY'
                  ? 'bg-sky-600 text-white'
                  : 'bg-[#0B111A] border border-[#233044] text-slate-300 hover:text-white'
              }`}
            >
              <PackagePlus className="w-3.5 h-3.5" />
              Receive &amp; Putaway
            </button>
            <button
              type="button"
              onClick={() => setTransferTab('RELOCATE')}
              className={`px-2.5 py-1.5 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                transferTab === 'RELOCATE'
                  ? 'bg-sky-600 text-white'
                  : 'bg-[#0B111A] border border-[#233044] text-slate-300 hover:text-white'
              }`}
            >
              <ArrowRightLeft className="w-3.5 h-3.5" />
              Relocate HU
            </button>
          </div>
        </div>

        <form onSubmit={handleDispatchConveyorPutaway} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end text-xs">
          {transferTab === 'PUTAWAY' ? (
            <>
              <div className="md:col-span-4">
                <label htmlFor="shuttle-sku" className="block text-slate-400 mb-1">
                  Inbound Item / SKU
                </label>
                <select
                  id="shuttle-sku"
                  value={putawaySkuId}
                  onChange={(e) => setPutawaySkuId(e.target.value)}
                  className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white"
                >
                  {bundle.skus.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <label htmlFor="shuttle-qty" className="block text-slate-400 mb-1">
                  Qty
                </label>
                <input
                  id="shuttle-qty"
                  type="number"
                  min={1}
                  max={50}
                  value={putawayQty}
                  onChange={(e) => setPutawayQty(Number(e.target.value))}
                  className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white"
                />
              </div>
            </>
          ) : (
            <div className="md:col-span-6">
              <label htmlFor="shuttle-hu" className="block text-slate-400 mb-1">
                Existing Handling Unit to Move
              </label>
              <select
                id="shuttle-hu"
                value={relocateHuId}
                onChange={(e) => setRelocateHuId(e.target.value)}
                className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white"
              >
                {bundle.handlingUnits.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.huCode} · {h.skuCode} (×{h.quantity}) · [{h.status}] in {h.binCode ?? 'RCV'}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="md:col-span-3">
            <label htmlFor="shuttle-dest-bin" className="block text-slate-400 mb-1">
              Responsible Aisle &amp; Target Bin
            </label>
            <select
              id="shuttle-dest-bin"
              value={putawayTargetBinId}
              onChange={(e) => {
                setPutawayTargetBinId(e.target.value);
                setSelectedBinId(e.target.value);
              }}
              className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white"
            >
              {bundle.bins
                .filter((b) => b.zoneType !== 'RECEIVING')
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.aisle} (L{b.level} · {b.zoneCode})
                  </option>
                ))}
            </select>
          </div>

          <div className="md:col-span-3 flex items-center gap-1.5">
            <button
              type="submit"
              disabled={busy}
              className="flex-1 px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-medium cursor-pointer whitespace-nowrap"
            >
              {busy ? 'Dispatching…' : transferTab === 'PUTAWAY' ? 'Send to Aisle' : 'Relocate HU'}
            </button>
            <button
              type="button"
              onClick={() =>
                setShuttle((prev) => completeActiveShuttleJobInstantly(prev, bundle.warehouse, bundle.racks))
              }
              disabled={shuttle.phase === 'IDLE'}
              title="Complete active conveyor/putaway animation"
              className="px-2.5 py-1.5 rounded bg-[#0B111A] hover:bg-[#1A2332] disabled:opacity-40 border border-[#233044] text-amber-300 cursor-pointer shrink-0"
            >
              <FastForward className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShuttle((prev) => resetShuttleToPickupDock(prev, stagedInReceivingCount))}
              disabled={shuttle.phase === 'IDLE'}
              title="Park AMR-S02 empty at Receiving pickup bay"
              className="px-2.5 py-1.5 rounded bg-[#0B111A] hover:bg-[#1A2332] disabled:opacity-40 border border-[#233044] text-slate-300 cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </form>

        {/* Latest shuttle status readout */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400 pt-1">
          <span>
            {shuttle.eventHistory[shuttle.eventHistory.length - 1]?.message ??
              'AMR-S02 parked empty at Receiving pickup bay.'}
          </span>
          <span className="tabular-nums text-slate-300">
            Cargo: {shuttle.carryingCargo ? shuttle.activeJob?.huCode ?? 'LOADED' : 'EMPTY'} · Deck {shuttle.liftHeightMeters.toFixed(2)}m · Completed: {shuttle.completedJobsCount}
          </span>
        </div>
      </section>

      {/* Connected 3-Column Operational Panel below the 3D Viewport */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Column 1: Mission Planner & Controls */}
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
              <Bot className="w-4 h-4 text-teal-400" />
              AMR Mission Planner (SIMULATED)
            </h2>
            <span className="font-mono text-xs text-amber-400">{amr.state}</span>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <label htmlFor="twin-audit-select" className="block text-slate-400 mb-1">
                Linked Simulated Audit Session
              </label>
              <select
                id="twin-audit-select"
                value={activeAuditId}
                onChange={(e) => setActiveAuditId(e.target.value)}
                className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white"
              >
                <option value="">Auto-create SIMULATED audit on assign</option>
                {simAudits.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} ({a.status} · {a.observationCount} obs)
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="twin-target-bin" className="block text-slate-400 mb-1">
                  Target Bin
                </label>
                <select
                  id="twin-target-bin"
                  value={targetBinId}
                  onChange={(e) => {
                    setTargetBinId(e.target.value);
                    setSelectedBinId(e.target.value);
                  }}
                  className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white"
                >
                  {bundle.bins.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} (L{b.level} · {b.aisle})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="twin-sim-qty" className="block text-slate-400 mb-1">
                  Simulated Sensor Read Qty
                </label>
                <input
                  id="twin-sim-qty"
                  type="number"
                  min={0}
                  value={simObservedQty}
                  onChange={(e) => setSimObservedQty(Number(e.target.value))}
                  className="w-full rounded bg-[#0B111A] border border-[#233044] px-2.5 py-1.5 font-mono text-white"
                />
              </div>
            </div>

            {/* State Machine Controls */}
            <div className="grid grid-cols-3 gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setAmr((p) => (p.state === 'PAUSED' ? resumeAmrMission(p) : pauseAmrMission(p)))}
                disabled={
                  amr.state === 'IDLE' ||
                  amr.state === 'MISSION_ASSIGNED' ||
                  amr.state === 'OBSERVATION_READY' ||
                  amr.state === 'COMPLETED' ||
                  amr.state === 'CANCELLED'
                }
                className="py-1.5 px-2 rounded bg-[#0B111A] hover:bg-[#1A2332] disabled:opacity-40 border border-[#233044] text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Pause className="w-3 h-3" />
                {amr.state === 'PAUSED' ? 'Resume' : 'Pause'}
              </button>
              <button
                type="button"
                onClick={handleReturnToDock}
                disabled={amr.state === 'IDLE' || amr.state === 'RETURNING' || amr.state === 'COMPLETED'}
                className="py-1.5 px-2 rounded bg-[#0B111A] hover:bg-[#1A2332] disabled:opacity-40 border border-[#233044] text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Home className="w-3 h-3" />
                Dock
              </button>
              <button
                type="button"
                onClick={() => setAmr((p) => cancelAmrMission(p))}
                disabled={amr.state === 'IDLE' || amr.state === 'COMPLETED'}
                className="py-1.5 px-2 rounded bg-[#0B111A] hover:bg-[#1A2332] disabled:opacity-40 border border-[#233044] text-red-300 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Square className="w-3 h-3" />
                Cancel
              </button>
            </div>

            <button
              type="button"
              onClick={() => setAmr((p) => resetAmrToDock(p))}
              className="w-full py-1.5 rounded bg-[#0B111A] hover:bg-[#1A2332] border border-[#233044] text-slate-400 hover:text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Reset AMR to Charging Dock
            </button>
          </div>

          {/* Simulated Telemetry Readout */}
          <div className="border-t border-[#1E2A3B] pt-3 grid grid-cols-2 gap-2 text-xs">
            <div>
              <div className="text-slate-500">Mission / Robot</div>
              <div className="font-mono text-slate-200">{amr.missionCode ?? 'Unassigned'} · {amr.robotId}</div>
            </div>
            <div>
              <div className="text-slate-500">Mast Elevation</div>
              <div className="font-mono text-teal-400 tabular-nums">
                {amr.mastHeightMeters.toFixed(2)}m / {amr.targetMastHeightMeters.toFixed(2)}m
              </div>
            </div>
            <div>
              <div className="text-slate-500">Simulated Travel</div>
              <div className="font-mono text-slate-200 tabular-nums">
                {amr.traveledDistanceMeters.toFixed(1)}m / {amr.plannedDistanceMeters.toFixed(1)}m
              </div>
            </div>
            <div>
              <div className="text-slate-500">Waypoints / Elapsed</div>
              <div className="font-mono text-slate-200 tabular-nums">
                {Math.max(0, amr.waypoints.length - amr.currentWaypointIndex)} rem · {amr.elapsedSeconds.toFixed(1)}s
              </div>
            </div>
          </div>
        </section>

        {/* Column 2: Operator-Gated Simulated Observation Submission & Event Log */}
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-4">
          <h2 className="text-sm font-semibold text-white">AMR Observation Gate & Audit API</h2>

          {amr.observation ? (
            <div className="rounded-md border border-amber-600/50 bg-[#0B111A] p-3.5 space-y-3 text-xs">
              <div className="flex items-center justify-between font-mono">
                <span className="text-amber-400 font-semibold">SIMULATED_AMR OBSERVATION READY</span>
                <span className="text-slate-400">{amr.observation.deviceId}</span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="text-slate-500">Target</div>
                  <div className="font-mono text-white font-semibold">
                    {amr.observation.binCode} · {amr.observation.skuCode}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Expected</div>
                  <div className="font-mono text-slate-200 tabular-nums font-semibold">
                    {amr.observation.expectedQuantityAtScan}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Observed (Sim)</div>
                  <div className="font-mono text-amber-300 tabular-nums font-semibold">
                    {amr.observation.observedQuantity} (Δ {amr.observation.observedQuantity - amr.observation.expectedQuantityAtScan})
                  </div>
                </div>
              </div>

              <div className="text-[11px] font-mono text-slate-400 break-all">
                event_id: {amr.observation.eventId}
              </div>

              {!amr.observation.submitted ? (
                <button
                  type="button"
                  onClick={handleSubmitObservation}
                  disabled={busy}
                  className="w-full py-2 px-3 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  Submit Observation to Audit API
                </button>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-emerald-400 font-medium">
                    <CheckCircle2 className="w-4 h-4" />
                    Persisted via POST /observations/events (duplicate locked)
                  </div>
                  <button
                    type="button"
                    onClick={handleRunReconciliation}
                    disabled={busy}
                    className="w-full py-2 px-3 rounded-md bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-medium cursor-pointer"
                  >
                    Run Deterministic Reconciliation
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded border border-[#1E2A3B] bg-[#0B111A] p-3 text-xs text-slate-400 leading-relaxed">
              Assign and run a simulated mission to inspect a bin. When the telescopic mast completes scanning, the generated <span className="font-mono text-slate-200">SIMULATED_AMR</span> observation appears here for explicit operator submission.
            </div>
          )}

          {/* Mission Event History */}
          <div>
            <div className="text-xs font-semibold text-slate-300 mb-1.5">Mission Telemetry Log (Simulated)</div>
            <div className="max-h-[160px] overflow-y-auto space-y-1.5 pr-1">
              {[...amr.eventHistory].reverse().map((ev, idx) => (
                <div key={idx} className="text-[11px] rounded bg-[#0B111A] border border-[#1E2A3B] px-2.5 py-1.5">
                  <span className="font-mono text-teal-400 mr-1.5">[{ev.state}]</span>
                  <span className="text-slate-300">{ev.message}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Column 3: Selected Bin Real-Data Inspector */}
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Selected Bin Inspector</h2>
            {selectedBin && (
              <span className="font-mono text-xs text-teal-400">{selectedBin.code} · {selectedBin.zoneCode}</span>
            )}
          </div>

          {selectedBin ? (
            <div className="space-y-3 text-xs">
              <div className="rounded bg-[#0B111A] border border-[#1E2A3B] p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-400">Persisted UUID</span>
                  <span className="font-mono text-slate-300">{selectedBin.id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Rack / Level / Aisle</span>
                  <span className="font-mono text-slate-200">
                    {selectedBin.rackCode} · Level {selectedBin.level} · {selectedBin.aisle}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Capacity Limit</span>
                  <span className="font-mono text-slate-200 tabular-nums">
                    {selectedBin.capacityUnits} units / {selectedBin.maxWeightKg} kg
                  </span>
                </div>
              </div>

              <div>
                <div className="text-slate-300 font-semibold mb-1.5">Persisted Expected Stock</div>
                {selectedBinInv.length === 0 ? (
                  <p className="text-slate-500">Bin is currently empty.</p>
                ) : (
                  selectedBinInv.map((rec) => (
                    <div
                      key={rec.id}
                      className="rounded bg-[#0B111A] border border-[#1E2A3B] p-2.5 flex items-center justify-between"
                    >
                      <div>
                        <div className="font-mono font-semibold text-white">{rec.skuCode}</div>
                        <div className="text-slate-400">{rec.skuName}</div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <div className="text-sm font-semibold text-white">Exp: {rec.expectedQuantity}</div>
                        <div className="text-[11px] text-slate-500">rev.{rec.revision}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div>
                <div className="text-slate-300 font-semibold mb-1.5">
                  Audit Findings on {selectedBin.code} ({selectedBinFindings.length})
                </div>
                {selectedBinFindings.length === 0 ? (
                  <p className="text-slate-500">No discrepancy findings recorded for this bin.</p>
                ) : (
                  <div className="space-y-2">
                    {selectedBinFindings.map((f) => (
                      <div
                        key={f.id}
                        className="rounded border border-red-800/60 bg-red-950/30 p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between font-mono">
                          <span className="text-red-300 font-semibold">
                            {f.findingType} ({f.discrepancy !== null && f.discrepancy > 0 ? `+${f.discrepancy}` : f.discrepancy ?? 'N/A'})
                          </span>
                          <span className="text-slate-300">{f.state}</span>
                        </div>
                        <div className="text-slate-400">
                          {f.source} ({f.origin}) · Exp {f.expectedQuantity} vs Obs {f.observedQuantity ?? '—'}
                        </div>
                        <button
                          type="button"
                          onClick={() => onSelectFinding(f)}
                          className="w-full py-1.5 rounded bg-teal-600 hover:bg-teal-500 text-white font-medium cursor-pointer"
                        >
                          Open Review & Explain SOP
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-400">Click any bin in the 3D warehouse to inspect it.</p>
          )}
        </section>
      </div>
    </div>
  );
};
