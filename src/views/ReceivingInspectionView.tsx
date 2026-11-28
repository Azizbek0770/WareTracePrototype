import React, { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, Compass, QrCode, ShieldAlert, XCircle } from 'lucide-react';
import type { WarehouseDetailBundle } from '../domain/types';
import type { PutawayJobRequest } from '../domain/putawayShuttleMachine';
import { PageGuideStrip } from '../components/PageGuideStrip';
import { api } from '../lib/apiClient';

interface ReceivingInspectionViewProps {
  mode: 'receiving' | 'inspection';
  bundle: WarehouseDetailBundle;
  onRefresh: () => Promise<void>;
  onQueueShuttleJob?: (job: PutawayJobRequest, navigateToTwin?: boolean) => void;
  onNavigateToTwin?: () => void;
}

export const ReceivingInspectionView: React.FC<ReceivingInspectionViewProps> = ({
  mode,
  bundle,
  onRefresh,
  onQueueShuttleJob,
  onNavigateToTwin,
}) => {
  // Receiving state
  const [lookupInput, setLookupInput] = useState('HU-RIX-1004');
  const [lookupResult, setLookupResult] = useState<Awaited<ReturnType<typeof api.lookupCode>> | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [newSkuId, setNewSkuId] = useState(bundle.skus[0]?.id ?? '');
  const [newQty, setNewQty] = useState(6);
  const [newLot, setNewLot] = useState('LOT-26-RCV-9');
  const [newHuCode, setNewHuCode] = useState('');
  const [receiveMsg, setReceiveMsg] = useState<string | null>(null);
  const [receiveErr, setReceiveErr] = useState<string | null>(null);

  // Inspection & Quarantine state
  const inspectableHus = bundle.handlingUnits.filter(
    (h) => h.status === 'IN_INSPECTION' || h.status === 'AVAILABLE' || h.status === 'QUARANTINED',
  );
  const [selectedHuId, setSelectedHuId] = useState(
    bundle.handlingUnits.find((h) => h.status === 'IN_INSPECTION')?.id ?? inspectableHus[0]?.id ?? '',
  );
  const [checklist, setChecklist] = useState({
    packagingIntact: true,
    labelLegible: true,
    sealVerified: true,
    quantityMatchesManifest: true,
  });
  const [verdict, setVerdict] = useState<'PASS' | 'FAIL'>('PASS');
  const [inspNotes, setInspNotes] = useState('');
  const [evidenceRef, setEvidenceRef] = useState('EVD-QA-2026-1127');
  const [putawayBinId, setPutawayBinId] = useState(
    bundle.bins.find((b) => b.zoneType === 'STORAGE' && b.code !== 'A-01')?.id ??
      bundle.bins.find((b) => b.zoneType === 'STORAGE')?.id ??
      '',
  );
  const [inspMsg, setInspMsg] = useState<string | null>(null);
  const [inspErr, setInspErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    return () => {
      if (videoRef.current?.srcObject) {
        (videoRef.current.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setLookupResult(null);
    try {
      const res = await api.lookupCode(bundle.warehouse.id, lookupInput);
      setLookupResult(res);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Code lookup failed.');
    }
  };

  const handleToggleCamera = async () => {
    setCameraError(null);
    if (cameraActive) {
      if (videoRef.current?.srcObject) {
        (videoRef.current.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
        videoRef.current.srcObject = null;
      }
      setCameraActive(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Browser camera API is unavailable in this environment. Use manual barcode/QR entry.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 50);
    } catch {
      setCameraError('Camera access was denied or no hardware camera is attached. Manual code verification remains available.');
    }
  };

  const handleRegisterReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    setReceiveErr(null);
    setReceiveMsg(null);
    setBusy(true);
    try {
      const res = await api.registerReceivingHu(bundle.warehouse.id, {
        skuId: newSkuId,
        quantity: Number(newQty),
        lotNumber: newLot,
        huCode: newHuCode.trim() || undefined,
      });
      setReceiveMsg(
        `Registered ${res.huCode} (${res.barcode}) at ${res.binCode} with status ${res.status}. Receiving conveyor arrival queued in 3D Twin.`,
      );
      if (onQueueShuttleJob) {
        onQueueShuttleJob(
          {
            jobId: `rcv-${res.id}`,
            warehouseId: bundle.warehouse.id,
            mode: 'RECEIVE_ONLY',
            huCode: res.huCode,
            skuCode: res.skuCode,
            quantity: res.quantity,
            targetBinId: res.binId,
            targetBinCode: res.binCode,
            targetAisle: 'Receiving Lane',
            targetBinPos: null,
            targetStandoff: null,
          },
          false,
        );
      }
      setNewHuCode('');
      await onRefresh();
    } catch (err) {
      setReceiveErr(err instanceof Error ? err.message : 'Failed to register receipt.');
    } finally {
      setBusy(false);
    }
  };

  const handleInspectionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInspErr(null);
    setInspMsg(null);
    if (!selectedHuId) {
      setInspErr('Select a handling unit to inspect.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.submitInspection(bundle.warehouse.id, {
        handlingUnitId: selectedHuId,
        verdict,
        checklist,
        notes: inspNotes,
        evidenceRef: evidenceRef.trim() || undefined,
        putawayBinId: verdict === 'PASS' ? putawayBinId : undefined,
      });
      setInspMsg(
        verdict === 'FAIL'
          ? `Recorded FAIL inspection. ${res.huCode} segregated into Quarantine bin ${res.targetBinCode}. AMR-S02 putaway job queued for 3D Twin.`
          : `Recorded PASS inspection. ${res.huCode} transitioned to AVAILABLE in ${res.targetBinCode} (${res.targetAisle}). AMR-S02 putaway job queued for 3D Twin.`,
      );
      const destBin = bundle.bins.find((b) => b.id === res.targetBinId);
      if (onQueueShuttleJob && destBin) {
        onQueueShuttleJob(
          {
            jobId: `insp-put-${res.id}`,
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
          },
          false,
        );
      }
      setInspNotes('');
      await onRefresh();
    } catch (err) {
      setInspErr(err instanceof Error ? err.message : 'Failed to record inspection.');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'receiving') {
    return (
      <div className="space-y-6">
        <div className="pb-4 border-b border-[#233044]">
          <h1 className="text-xl font-semibold text-white">Receiving &amp; Identification</h1>
          <p className="text-sm text-slate-400">
            Verify inbound barcodes/QR codes and stage new Handling Units into {bundle.warehouse.code}.
          </p>
        </div>

        <PageGuideStrip
          pageTitle="Receiving & Handling Units"
          summary="Scan or type a Handling Unit / SKU barcode to verify identity, or register new inbound stock into staging."
          sapEndpoint="OData · API_INBOUND_DELIVERY_SRV"
          steps={[
            {
              label: 'Verify an identifier',
              detail: 'Click a quick-verify chip or scan a HU/EAN barcode to match persisted warehouse records.',
            },
            {
              label: 'Register inbound receipt',
              detail: 'Create a new Handling Unit in Receiving Staging (Z-RCV) with status IN_INSPECTION.',
            },
            {
              label: 'Pass to Quality Inspection',
              detail: 'Move staged HUs through the Inspection checklist before releasing into available SAP stock.',
            },
          ]}
          sapMappings={[
            {
              waretraceField: 'handling_units',
              sapObject: '/SCWM/HUHDR / VEKP',
              direction: 'Bi-Directional',
              notes: 'Handling Unit code, SSCC/QR barcode, lot/batch, and staging bin assignment',
            },
            {
              waretraceField: 'Register Receipt',
              sapObject: 'API_INBOUND_DELIVERY_SRV',
              direction: 'Outbound → SAP',
              notes: 'Posts inbound goods receipt (GR) in quality-inspection stock type Q4',
            },
          ]}
          sapSamplePayload={{
            InboundDelivery: '180004921',
            HandlingUnit: 'HU-RIX-1004',
            StockType: 'Q4',
            StagingBin: 'RCV-01',
          }}
        />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Barcode / QR Lookup + Optional Camera Capture */}
          <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <QrCode className="w-4 h-4 text-teal-400" />
                Identifier Verification & Lookup
              </h2>
              <button
                type="button"
                onClick={handleToggleCamera}
                className="px-3 py-1.5 rounded bg-[#1A2332] hover:bg-[#233044] border border-[#2D3E56] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                {cameraActive ? 'Stop Camera' : 'Camera Capture'}
              </button>
            </div>

            {cameraError && (
              <div className="p-3 rounded bg-amber-950/40 border border-amber-700/50 text-xs text-amber-200">
                {cameraError}
              </div>
            )}

            {cameraActive && (
              <div className="rounded border border-[#233044] bg-black overflow-hidden">
                <video ref={videoRef} autoPlay playsInline muted className="w-full h-44 object-cover" />
                <div className="px-3 py-1.5 text-[11px] text-slate-400 bg-[#0B111A]">
                  Live camera feed active. Note: native ZXing-C++ binary decoder is unavailable in standalone browser mode; confirm decoded code below.
                </div>
              </div>
            )}

            <form onSubmit={handleLookup} className="flex gap-2">
              <label htmlFor="barcode-lookup" className="sr-only">
                Barcode, QR, HU, SKU, or Bin Identifier
              </label>
              <input
                id="barcode-lookup"
                type="text"
                value={lookupInput}
                onChange={(e) => setLookupInput(e.target.value)}
                placeholder="Enter HU-RIX-1004, QR-HU-RIX-1001, SKU-001, or A-01..."
                className="flex-1 rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-sm font-mono text-white"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 text-white text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                Verify Code
              </button>
            </form>

            {/* Quick clickable persisted sample identifiers */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-slate-500">Quick verify:</span>
              {['HU-RIX-1001', 'HU-RIX-1004', 'HU-RIX-1007', '4750100001011', 'A-01'].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setLookupInput(sample)}
                  className="px-2 py-0.5 rounded bg-[#0B111A] border border-[#233044] hover:border-teal-500/50 font-mono text-slate-300 cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>

            {lookupError && (
              <div className="p-3 rounded bg-red-950/50 border border-red-800/60 text-xs text-red-200">
                {lookupError}
              </div>
            )}

            {lookupResult && (
              <div className="rounded-md border border-teal-500/40 bg-[#0B111A] p-4 space-y-2 text-xs">
                <div className="font-mono text-teal-400 font-semibold">
                  VERIFIED MATCH · {lookupResult.matchedType}
                </div>
                {lookupResult.handlingUnit && (
                  <div className="grid grid-cols-2 gap-2 text-slate-200">
                    <div>HU: <span className="font-mono font-semibold">{lookupResult.handlingUnit.huCode}</span></div>
                    <div>Status: <span className="font-mono text-amber-300">{lookupResult.handlingUnit.status}</span></div>
                    <div>SKU: <span className="font-mono">{lookupResult.handlingUnit.skuCode}</span></div>
                    <div>Quantity: <span className="font-mono tabular-nums">{lookupResult.handlingUnit.quantity}</span></div>
                    <div>Bin: <span className="font-mono">{lookupResult.handlingUnit.binCode ?? 'Unassigned'}</span></div>
                    <div>Lot: <span className="font-mono">{lookupResult.handlingUnit.lotNumber}</span></div>
                  </div>
                )}
                {!lookupResult.handlingUnit && lookupResult.sku && (
                  <div className="text-slate-200">
                    SKU <span className="font-mono font-semibold">{lookupResult.sku.code}</span> — {lookupResult.sku.name} (Barcode {lookupResult.sku.barcode}, {lookupResult.sku.weightKg} kg)
                  </div>
                )}
                {!lookupResult.handlingUnit && !lookupResult.sku && lookupResult.bin && (
                  <div className="text-slate-200">
                    Bin <span className="font-mono font-semibold">{lookupResult.bin.code}</span> · {lookupResult.bin.zoneCode} · Capacity {lookupResult.bin.capacityUnits} units
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Register Inbound Handling Unit */}
          <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">Register Inbound Handling Unit</h2>
            <p className="text-xs text-slate-400">
              New receipts land in Receiving Staging with status <span className="font-mono text-slate-200">IN_INSPECTION</span> and require Quality Inspection before joining normal stock.
            </p>
            <form onSubmit={handleRegisterReceipt} className="space-y-3">
              <div>
                <label htmlFor="rcv-sku" className="block text-xs text-slate-400 mb-1">SKU</label>
                <select
                  id="rcv-sku"
                  value={newSkuId}
                  onChange={(e) => setNewSkuId(e.target.value)}
                  className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-sm text-white"
                >
                  {bundle.skus.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="rcv-qty" className="block text-xs text-slate-400 mb-1">Quantity</label>
                  <input
                    id="rcv-qty"
                    type="number"
                    min={1}
                    value={newQty}
                    onChange={(e) => setNewQty(Number(e.target.value))}
                    className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label htmlFor="rcv-lot" className="block text-xs text-slate-400 mb-1">Lot Number</label>
                  <input
                    id="rcv-lot"
                    type="text"
                    value={newLot}
                    onChange={(e) => setNewLot(e.target.value)}
                    className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-sm font-mono text-white"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="rcv-hucode" className="block text-xs text-slate-400 mb-1">
                  Optional Custom HU Code (auto-generated if blank)
                </label>
                <input
                  id="rcv-hucode"
                  type="text"
                  value={newHuCode}
                  onChange={(e) => setNewHuCode(e.target.value)}
                  placeholder="e.g. HU-RIX-2040"
                  className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-sm font-mono text-white"
                />
              </div>
              {receiveErr && <div className="p-2.5 rounded bg-red-950/50 border border-red-800/60 text-xs text-red-200">{receiveErr}</div>}
              {receiveMsg && (
                <div className="p-2.5 rounded bg-emerald-950/50 border border-emerald-800/60 text-xs text-emerald-200 flex flex-wrap items-center justify-between gap-2">
                  <span>{receiveMsg}</span>
                  {onNavigateToTwin && (
                    <button
                      type="button"
                      onClick={onNavigateToTwin}
                      className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Compass className="w-3.5 h-3.5" />
                      Watch Conveyor in 3D Twin
                    </button>
                  )}
                </div>
              )}
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-sm font-medium cursor-pointer"
              >
                {busy ? 'Recording...' : 'Register Receipt'}
              </button>
            </form>
          </section>
        </div>
      </div>
    );
  }

  // INSPECTION & QUARANTINE MODE
  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-[#233044]">
        <h1 className="text-xl font-semibold text-white">Inspection &amp; Quarantine</h1>
        <p className="text-sm text-slate-400">
          Run SOP-QRN-02 quality checks. Failed HUs move to Quarantine and emit timestamped live events.
        </p>
      </div>

      <PageGuideStrip
        pageTitle="Quality Inspection & Quarantine"
        summary="Record PASS to put away stock or FAIL to isolate damaged units in Quarantine — every verdict logs to the Live Event Feed."
        sapEndpoint="SAP QM · QM01 / API_INSPECTIONLOT_SRV"
        steps={[
          {
            label: 'Select staged Handling Unit',
            detail: 'Pick an IN_INSPECTION unit awaiting QA release in receiving staging.',
          },
          {
            label: 'Complete SOP-QRN-02 checklist',
            detail: 'Unchecking any safety or seal check automatically sets the verdict to FAIL → Quarantine.',
          },
          {
            label: 'Record verdict & emit SAP QM event',
            detail: 'PASS puts away to storage; FAIL transfers immediately to QRN-01 and logs a QM notification event.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'Inspection FAIL',
            sapObject: 'QM01 / QALS Usage Decision R',
            direction: 'Outbound → SAP',
            notes: 'Blocks stock into SAP blocked stock type B6 and moves HU to Quarantine bin',
          },
          {
            waretraceField: 'Inspection PASS',
            sapObject: 'QALS Usage Decision A',
            direction: 'Outbound → SAP',
            notes: 'Releases stock to unrestricted type F2 and confirms putaway warehouse task',
          },
        ]}
        sapSamplePayload={{
          InspectionLot: '1700008421',
          UsageDecision: verdict === 'PASS' ? 'A' : 'R',
          StockTypeTarget: verdict === 'PASS' ? 'F2' : 'B6',
          QuarantineBin: verdict === 'FAIL' ? 'QRN-01' : undefined,
        }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-white">Execute Handling Unit Quality Checklist</h2>
          <form onSubmit={handleInspectionSubmit} className="space-y-4">
            <div>
              <label htmlFor="insp-hu" className="block text-xs text-slate-400 mb-1">
                Handling Unit
              </label>
              <select
                id="insp-hu"
                value={selectedHuId}
                onChange={(e) => setSelectedHuId(e.target.value)}
                className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-sm font-mono text-white"
              >
                {inspectableHus.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.huCode} · {h.skuCode} (Qty {h.quantity}) · [{h.status}] in {h.binCode ?? 'DOCK'}
                  </option>
                ))}
              </select>
            </div>

            <fieldset className="space-y-2 rounded border border-[#1E2A3B] bg-[#0B111A] p-3">
              <legend className="text-xs font-medium text-slate-300 px-1">SOP-QRN-02 Mandatory Criteria</legend>
              {(
                [
                  ['packagingIntact', 'Outer packaging intact (no crush or moisture damage)'],
                  ['labelLegible', 'Barcode & human-readable SKU/HU labels legible'],
                  ['sealVerified', 'Factory tamper-evident seal verified intact'],
                  ['quantityMatchesManifest', 'Physical unit count matches inbound manifest'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checklist[key]}
                    onChange={(e) => {
                      const next = { ...checklist, [key]: e.target.checked };
                      setChecklist(next);
                      if (!e.target.checked) setVerdict('FAIL');
                    }}
                    className="rounded border-slate-600 accent-teal-500"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-xs text-slate-400 mb-1">Inspection Verdict</div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setVerdict('PASS')}
                    className={`flex-1 py-2 rounded text-xs font-semibold flex items-center justify-center gap-1.5 border cursor-pointer ${
                      verdict === 'PASS'
                        ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                        : 'bg-[#0B111A] border-[#233044] text-slate-400'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    PASS
                  </button>
                  <button
                    type="button"
                    onClick={() => setVerdict('FAIL')}
                    className={`flex-1 py-2 rounded text-xs font-semibold flex items-center justify-center gap-1.5 border cursor-pointer ${
                      verdict === 'FAIL'
                        ? 'bg-red-600/20 border-red-500 text-red-300'
                        : 'bg-[#0B111A] border-[#233044] text-slate-400'
                    }`}
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    FAIL → Quarantine
                  </button>
                </div>
              </div>

              {verdict === 'PASS' && (
                <div>
                  <label htmlFor="putaway-bin" className="block text-xs text-slate-400 mb-1">
                    Destination Storage Bin
                  </label>
                  <select
                    id="putaway-bin"
                    value={putawayBinId}
                    onChange={(e) => setPutawayBinId(e.target.value)}
                    className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-xs font-mono text-white"
                  >
                    {bundle.bins
                      .filter((b) => !b.isQuarantine && b.zoneType === 'STORAGE')
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.code} ({b.zoneCode})
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="insp-evd" className="block text-xs text-slate-400 mb-1">Evidence Reference</label>
                <input
                  id="insp-evd"
                  type="text"
                  value={evidenceRef}
                  onChange={(e) => setEvidenceRef(e.target.value)}
                  className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="insp-notes" className="block text-xs text-slate-400 mb-1">Inspector Notes</label>
                <input
                  id="insp-notes"
                  type="text"
                  value={inspNotes}
                  onChange={(e) => setInspNotes(e.target.value)}
                  placeholder="Describe defect or verification details..."
                  className="w-full rounded-md bg-[#0B111A] border border-[#233044] px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            {inspErr && (
              <div className="p-2.5 rounded bg-red-950/50 border border-red-800/60 text-xs text-red-200 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                {inspErr}
              </div>
            )}
            {inspMsg && (
              <div className="p-2.5 rounded bg-emerald-950/50 border border-emerald-800/60 text-xs text-emerald-200 flex flex-wrap items-center justify-between gap-2">
                <span>{inspMsg}</span>
                {onNavigateToTwin && (
                  <button
                    type="button"
                    onClick={onNavigateToTwin}
                    className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Compass className="w-3.5 h-3.5" />
                    Watch AMR-S02 Putaway in 3D
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-sm font-medium cursor-pointer"
            >
              {busy ? 'Submitting...' : 'Record Inspection Decision'}
            </button>
          </form>
        </section>

        {/* Quarantine Register & Inspection History */}
        <section className="rounded-lg border border-[#233044] bg-[#111824] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-white">Inspection & Quarantine History</h2>
          <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
            {bundle.inspections.map((insp) => (
              <div key={insp.id} className="rounded border border-[#1E2A3B] bg-[#0B111A] p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-white">
                    {insp.huCode} · {insp.skuCode} · Bin {insp.binCode ?? 'N/A'}
                  </span>
                  <span className={`font-mono font-semibold ${insp.verdict === 'FAIL' ? 'text-red-400' : 'text-emerald-400'}`}>
                    {insp.verdict}
                  </span>
                </div>
                <p className="text-slate-300">{insp.notes}</p>
                <div className="text-slate-500 font-mono flex flex-wrap gap-x-3">
                  <span>Inspector: {insp.inspector}</span>
                  {insp.evidenceRef && <span>Ref: {insp.evidenceRef}</span>}
                  <span>{new Date(insp.createdAt).toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
