import React, { useMemo, useState } from 'react';
import { ArrowRightLeft, MapPin, Search } from 'lucide-react';
import type { WarehouseDetailBundle } from '../domain/types';
import type { PutawayJobRequest } from '../domain/putawayShuttleMachine';
import { PageGuideStrip } from '../components/PageGuideStrip';
import { api } from '../lib/apiClient';

interface InventoryViewProps {
  bundle: WarehouseDetailBundle;
  onInspectBinInTwin: (binId: string) => void;
  onRefresh?: () => Promise<void>;
  onQueueShuttleJob?: (job: PutawayJobRequest, navigateToTwin?: boolean) => void;
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  bundle,
  onInspectBinInTwin,
  onRefresh,
  onQueueShuttleJob,
}) => {
  const [query, setQuery] = useState('');
  const [zoneFilter, setZoneFilter] = useState<string>('ALL');
  const [selectedBinId, setSelectedBinId] = useState<string | null>(bundle.bins[0]?.id ?? null);
  const [relocateTargetByHu, setRelocateTargetByHu] = useState<Record<string, string>>({});
  const [relocateBusyId, setRelocateBusyId] = useState<string | null>(null);
  const [relocateMsg, setRelocateMsg] = useState<string | null>(null);
  const [relocateErr, setRelocateErr] = useState<string | null>(null);

  const binMap = useMemo(() => new Map(bundle.bins.map((b) => [b.id, b])), [bundle.bins]);

  const filteredInventory = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bundle.inventory.filter((rec) => {
      const bin = binMap.get(rec.binId);
      if (zoneFilter !== 'ALL' && bin?.zoneCode !== zoneFilter) return false;
      if (!q) return true;
      return (
        rec.binCode.toLowerCase().includes(q) ||
        rec.skuCode.toLowerCase().includes(q) ||
        rec.skuName.toLowerCase().includes(q) ||
        (bin?.aisle.toLowerCase().includes(q) ?? false)
      );
    });
  }, [bundle.inventory, binMap, query, zoneFilter]);

  const activeBin = selectedBinId ? binMap.get(selectedBinId) ?? null : null;
  const activeBinHus = bundle.handlingUnits.filter((h) => h.binId === selectedBinId);
  const activeBinTxs = bundle.transactions.filter((t) => t.binId === selectedBinId);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-[#233044]">
        <div>
          <h1 className="text-xl font-semibold text-white">Inventory &amp; Locations</h1>
          <p className="text-sm text-slate-400">
            Expected stock baseline, bin capacities, handling units, and transaction ledger for {bundle.warehouse.code}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-2.5 top-2.5" />
            <input
              type="search"
              aria-label="Filter inventory by bin, SKU, or aisle"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter bin, SKU, aisle..."
              className="pl-8 pr-3 py-1.5 rounded-md bg-[#111824] border border-[#233044] text-sm text-white placeholder:text-slate-500 w-56"
            />
          </div>
          <select
            aria-label="Filter by warehouse zone"
            value={zoneFilter}
            onChange={(e) => setZoneFilter(e.target.value)}
            className="px-3 py-1.5 rounded-md bg-[#111824] border border-[#233044] text-sm text-white"
          >
            <option value="ALL">All Zones ({bundle.zones.length})</option>
            {bundle.zones.map((z) => (
              <option key={z.id} value={z.code}>
                {z.code} — {z.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <PageGuideStrip
        pageTitle="Inventory & Locations"
        summary="Click any bin to view its handling units, 3D pose, and ledger history — or locate it directly in the 3D Twin."
        sapEndpoint="OData V4 · API_WAREHOUSE_STOCK_2"
        steps={[
          {
            label: 'Filter by zone, aisle, or SKU',
            detail: 'Narrow down storage racks (Aisles 1–3), receiving staging, dispatch bays, or quarantine.',
          },
          {
            label: 'Inspect bin revisions & HUs',
            detail: 'Click any row to inspect handling units, bin capacity, and revision-tracked stock movements.',
          },
          {
            label: 'Jump straight to 3D Twin',
            detail: 'Click Locate or View in 3D to frame the exact storage bin and check nearby AMR routes.',
          },
        ]}
        sapMappings={[
          {
            waretraceField: 'expectedQuantity',
            sapObject: 'LQUA / API_WAREHOUSE_STOCK_2',
            direction: 'Inbound → WT',
            notes: 'Quantities per StorageBin and Material synced as read-only operational baseline',
          },
          {
            waretraceField: 'storage_bins',
            sapObject: '/SCWM/LAGP',
            direction: 'Inbound → WT',
            notes: 'Storage type, aisle, stack, level, capacityUnits, and maxWeightKg',
          },
          {
            waretraceField: 'inventory_transactions',
            sapObject: 'API_MATERIAL_DOCUMENT_SRV',
            direction: 'Bi-Directional',
            notes: 'Maps GOODS_RECEIPT, PUTAWAY, PICK, and QUARANTINE_TRANSFER movement types',
          },
        ]}
        sapSamplePayload={{
          EWMWarehouse: bundle.warehouse.code,
          StorageBin: activeBin?.code ?? 'A-01',
          StorageType: activeBin?.zoneCode ?? 'Z-STR',
          RevisionTracked: true,
          ODataEntity: 'WarehouseStock',
        }}
      />

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 rounded-lg border border-[#233044] bg-[#111824] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#233044] flex items-center justify-between text-xs text-slate-400">
            <span>Expected Inventory Positions ({filteredInventory.length})</span>
            <span className="font-mono">LIVE BASELINE · READ-ONLY TO OBSERVATIONS</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2A3B] text-slate-400">
                  <th className="py-2.5 px-4 font-medium">Bin</th>
                  <th className="py-2.5 px-3 font-medium">Zone / Aisle</th>
                  <th className="py-2.5 px-3 font-medium">SKU</th>
                  <th className="py-2.5 px-3 font-medium text-right">Expected</th>
                  <th className="py-2.5 px-3 font-medium text-right">Quarantined</th>
                  <th className="py-2.5 px-3 font-medium text-right">Capacity</th>
                  <th className="py-2.5 px-3 font-medium text-right">Rev</th>
                  <th className="py-2.5 px-4 font-medium text-right">3D Twin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2A3B]">
                {filteredInventory.map((rec) => {
                  const bin = binMap.get(rec.binId);
                  const cap = bin?.capacityUnits ?? 20;
                  const utilPct = Math.min(100, Math.round((rec.expectedQuantity / cap) * 100));
                  const isSel = selectedBinId === rec.binId;
                  return (
                    <tr
                      key={rec.id}
                      onClick={() => setSelectedBinId(rec.binId)}
                      className={`cursor-pointer ${isSel ? 'bg-[#1A2638]' : 'hover:bg-[#162030]'}`}
                    >
                      <td className="py-2.5 px-4 font-mono font-semibold text-white">{rec.binCode}</td>
                      <td className="py-2.5 px-3 text-slate-400">
                        {bin?.zoneCode} · {bin?.aisle} (L{bin?.level})
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono text-slate-200">{rec.skuCode}</div>
                        <div className="text-slate-500 truncate max-w-[200px]">{rec.skuName}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-white">
                        {rec.expectedQuantity}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-400">
                        {rec.quarantinedQuantity > 0 ? rec.quarantinedQuantity : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        <span className={utilPct >= 80 ? 'text-red-400' : 'text-slate-300'}>
                          {utilPct}% ({rec.expectedQuantity}/{cap})
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-400">v{rec.revision}</td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectBinInTwin(rec.binId);
                          }}
                          className="px-2 py-1 rounded bg-[#1A2332] hover:bg-teal-600 text-teal-300 hover:text-white border border-[#2D3E56] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <MapPin className="w-3 h-3" />
                          Locate
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Selected Bin Detail Panel */}
        <div className="rounded-lg border border-[#233044] bg-[#111824] p-4 space-y-5">
          {activeBin ? (
            <>
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-xs font-mono text-teal-400">
                    {activeBin.zoneCode} · {activeBin.rackCode} · {activeBin.aisle}
                  </div>
                  <h2 className="text-lg font-semibold text-white mt-0.5">Bin {activeBin.code}</h2>
                  <div className="text-[11px] font-mono text-slate-500 mt-0.5">UUID: {activeBin.id}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onInspectBinInTwin(activeBin.id)}
                  className="px-2.5 py-1.5 rounded bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium cursor-pointer"
                >
                  View in 3D
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs bg-[#0B111A] border border-[#1E2A3B] rounded p-3">
                <div>
                  <div className="text-slate-500">Coordinates (m)</div>
                  <div className="font-mono text-slate-200 tabular-nums mt-0.5">
                    ({activeBin.posX}, {activeBin.posY}, {activeBin.posZ})
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">AMR Standoff (m)</div>
                  <div className="font-mono text-slate-200 tabular-nums mt-0.5">
                    ({activeBin.standoffX}, {activeBin.standoffZ})
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Unit Capacity</div>
                  <div className="font-mono text-slate-200 tabular-nums mt-0.5">{activeBin.capacityUnits} units</div>
                </div>
                <div>
                  <div className="text-slate-500">Max Load</div>
                  <div className="font-mono text-slate-200 tabular-nums mt-0.5">{activeBin.maxWeightKg} kg</div>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-300 mb-2">
                  Handling Units in {activeBin.code} ({activeBinHus.length})
                </h3>
                {relocateErr && (
                  <div className="mb-2 p-2 rounded bg-red-950/50 border border-red-800/60 text-xs text-red-200">
                    {relocateErr}
                  </div>
                )}
                {relocateMsg && (
                  <div className="mb-2 p-2 rounded bg-emerald-950/50 border border-emerald-800/60 text-xs text-emerald-200">
                    {relocateMsg}
                  </div>
                )}
                {activeBinHus.length === 0 ? (
                  <p className="text-xs text-slate-500">No handling units currently assigned to this bin.</p>
                ) : (
                  <div className="space-y-2">
                    {activeBinHus.map((hu) => {
                      const candidateBins = bundle.bins.filter(
                        (b) => b.id !== activeBin.id && b.zoneType !== 'RECEIVING',
                      );
                      const chosenDestId = relocateTargetByHu[hu.id] ?? candidateBins[0]?.id ?? '';
                      return (
                        <div key={hu.id} className="rounded border border-[#1E2A3B] bg-[#0B111A] p-2.5 text-xs space-y-2">
                          <div className="flex justify-between font-mono">
                            <span className="text-white font-semibold">{hu.huCode}</span>
                            <span
                              className={
                                hu.status === 'QUARANTINED'
                                  ? 'text-amber-400'
                                  : hu.status === 'AVAILABLE'
                                  ? 'text-emerald-400'
                                  : 'text-teal-400'
                              }
                            >
                              {hu.status}
                            </span>
                          </div>
                          <div className="text-slate-400">
                            {hu.skuCode} · Qty {hu.quantity} · Lot {hu.lotNumber}
                          </div>
                          {candidateBins.length > 0 && (
                            <div className="flex items-center gap-1.5 pt-1 border-t border-[#1A2434]">
                              <select
                                aria-label={`Destination bin for ${hu.huCode}`}
                                value={chosenDestId}
                                onChange={(e) =>
                                  setRelocateTargetByHu((prev) => ({ ...prev, [hu.id]: e.target.value }))
                                }
                                className="flex-1 min-w-0 rounded bg-[#111824] border border-[#233044] px-2 py-1 text-[11px] font-mono text-white"
                              >
                                {candidateBins.map((b) => (
                                  <option key={b.id} value={b.id}>
                                    → {b.code} ({b.aisle})
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={relocateBusyId === hu.id || !chosenDestId}
                                onClick={async () => {
                                  const destBin = binMap.get(chosenDestId);
                                  if (!destBin) return;
                                  setRelocateErr(null);
                                  setRelocateMsg(null);
                                  setRelocateBusyId(hu.id);
                                  try {
                                    const res = await api.executeTransfer(bundle.warehouse.id, {
                                      mode: 'RELOCATE_HU',
                                      handlingUnitId: hu.id,
                                      targetBinId: destBin.id,
                                    });
                                    setRelocateMsg(
                                      `Moved ${res.huCode} → ${destBin.code} (${destBin.aisle}). Opening 3D Twin for AMR-S02 delivery.`,
                                    );
                                    if (onRefresh) await onRefresh();
                                    if (onQueueShuttleJob) {
                                      const fromReceiving = activeBin.zoneType === 'RECEIVING';
                                      onQueueShuttleJob(
                                        {
                                          jobId: `inv-rel-${res.handlingUnitId}-${Date.now()}`,
                                          warehouseId: bundle.warehouse.id,
                                          mode: fromReceiving ? 'PUTAWAY' : 'RELOCATE',
                                          huCode: res.huCode,
                                          skuCode: res.skuCode,
                                          quantity: res.quantity,
                                          targetBinId: destBin.id,
                                          targetBinCode: destBin.code,
                                          targetAisle: destBin.aisle,
                                          targetBinPos: { x: destBin.posX, y: destBin.posY, z: destBin.posZ },
                                          targetStandoff: { x: destBin.standoffX, z: destBin.standoffZ },
                                          sourceBinCode: activeBin.code,
                                          sourceBinPos: { x: activeBin.posX, y: activeBin.posY, z: activeBin.posZ },
                                          sourceStandoff: fromReceiving
                                            ? null
                                            : { x: activeBin.standoffX, z: activeBin.standoffZ },
                                        },
                                        true,
                                      );
                                    }
                                  } catch (err) {
                                    setRelocateErr(
                                      err instanceof Error ? err.message : 'Failed to relocate handling unit.',
                                    );
                                  } finally {
                                    setRelocateBusyId(null);
                                  }
                                }}
                                className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <ArrowRightLeft className="w-3 h-3" />
                                {relocateBusyId === hu.id ? 'Moving…' : 'Move & Watch 3D'}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-300 mb-2">
                  Bin Transaction Ledger ({activeBinTxs.length})
                </h3>
                {activeBinTxs.length === 0 ? (
                  <p className="text-xs text-slate-500">No recent transactions logged for this bin.</p>
                ) : (
                  <div className="space-y-2">
                    {activeBinTxs.map((tx) => (
                      <div key={tx.id} className="rounded border border-[#1E2A3B] bg-[#0B111A] p-2.5 text-xs">
                        <div className="flex justify-between font-mono">
                          <span className="text-teal-400">{tx.transactionType} ({tx.quantityDelta > 0 ? `+${tx.quantityDelta}` : tx.quantityDelta})</span>
                          <span className="text-slate-500">v{tx.previousRevision}→v{tx.newRevision}</span>
                        </div>
                        <div className="text-slate-300 mt-0.5">{tx.reason}</div>
                        <div className="text-slate-500 mt-0.5">{tx.actor} · {new Date(tx.createdAt).toLocaleString()}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-400">Select a bin row to inspect its handling units and ledger.</p>
          )}
        </div>
      </div>
    </div>
  );
};
