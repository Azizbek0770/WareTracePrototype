import type {
  AuditFinding,
  AuditSnapshot,
  DataOrigin,
  KnowledgeDocument,
  KnowledgeQueryResult,
  ObservationSource,
  OptimizationScenario,
  ResolutionAction,
  RobotWaypoint,
  SimulatedSensorPayload,
  StockObservation,
  SystemStatus,
  UserRole,
  Warehouse,
  WarehouseDetailBundle,
} from '../domain/types';
import type {
  AuditPriorityItem,
  RepackagingEvaluation,
  StorageProposal,
} from '../domain/optimization';

// Session token lives strictly in JS memory (never localStorage/sessionStorage)
let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

const API_BASE_URL = (import.meta.env?.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '';

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  const url = path.startsWith('http') ? path : `${API_BASE_URL}${path}`;
  const res = await fetch(url, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  createSession: (actor: string, role: UserRole, passcode?: string) =>
    apiFetch<{ token: string; actor: string; role: UserRole; authMode: 'DEMO_SESSION' | 'PASSCODE_VERIFIED' }>(
      '/api/v1/auth/session',
      {
        method: 'POST',
        body: JSON.stringify({ actor, role, passcode }),
      },
    ),

  getSystemStatus: () => apiFetch<SystemStatus>('/api/v1/system/status'),

  listWarehouses: () => apiFetch<Warehouse[]>('/api/v1/warehouses'),

  getWarehouseBundle: (warehouseId: string) =>
    apiFetch<WarehouseDetailBundle>(`/api/v1/warehouses/${encodeURIComponent(warehouseId)}/bundle`),

  lookupCode: (warehouseId: string, code: string) =>
    apiFetch<{
      matchedType: 'HANDLING_UNIT' | 'SKU' | 'BIN';
      handlingUnit: WarehouseDetailBundle['handlingUnits'][number] | null;
      sku: WarehouseDetailBundle['skus'][number] | null;
      bin: WarehouseDetailBundle['bins'][number] | null;
    }>(`/api/v1/warehouses/${encodeURIComponent(warehouseId)}/receiving/lookup`, {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  registerReceivingHu: (
    warehouseId: string,
    payload: { skuId: string; quantity: number; lotNumber: string; huCode?: string },
  ) =>
    apiFetch<{
      id: string;
      huCode: string;
      barcode: string;
      binId: string;
      binCode: string;
      skuId: string;
      skuCode: string;
      quantity: number;
      status: string;
    }>(`/api/v1/warehouses/${encodeURIComponent(warehouseId)}/receiving/register`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  submitInspection: (
    warehouseId: string,
    payload: {
      handlingUnitId: string;
      verdict: 'PASS' | 'FAIL';
      checklist: {
        packagingIntact: boolean;
        labelLegible: boolean;
        sealVerified: boolean;
        quantityMatchesManifest: boolean;
      };
      notes: string;
      evidenceRef?: string;
      putawayBinId?: string;
    },
  ) =>
    apiFetch<{
      id: string;
      verdict: string;
      handlingUnitId: string;
      huCode: string;
      skuCode: string;
      quantity: number;
      targetBinId: string;
      targetBinCode: string;
      targetAisle: string;
    }>(`/api/v1/warehouses/${encodeURIComponent(warehouseId)}/inspections`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  executeTransfer: (
    warehouseId: string,
    payload:
      | {
          mode: 'RECEIVE_AND_PUTAWAY';
          skuId: string;
          quantity: number;
          targetBinId: string;
          lotNumber?: string;
          huCode?: string;
          notes?: string;
        }
      | {
          mode: 'RELOCATE_HU';
          handlingUnitId: string;
          targetBinId: string;
          notes?: string;
        },
  ) =>
    apiFetch<{
      mode: 'RECEIVE_AND_PUTAWAY' | 'RELOCATE_HU';
      handlingUnitId: string;
      huCode: string;
      skuId: string;
      skuCode: string;
      quantity: number;
      sourceBinId: string | null;
      sourceBinCode: string | null;
      targetBinId: string;
      targetBinCode: string;
      targetAisle: string;
      status: string;
    }>(`/api/v1/warehouses/${encodeURIComponent(warehouseId)}/transfers`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createAudit: (payload: {
    warehouseId: string;
    mode: DataOrigin;
    scopeBinIds: string[];
    notes: string;
  }) =>
    apiFetch<{ id: string; code: string; warehouseId: string; mode: DataOrigin; snapshotCount: number }>(
      '/api/v1/audits',
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  getAuditDetail: (auditId: string) =>
    apiFetch<{
      audit: {
        id: string;
        code: string;
        warehouseId: string;
        mode: DataOrigin;
        status: string;
        scopeBinIds: string[];
        createdBy: string;
        notes: string;
        startedAt: string;
      };
      snapshots: AuditSnapshot[];
      observations: StockObservation[];
    }>(`/api/v1/audits/${encodeURIComponent(auditId)}`),

  submitObservationEvent: (
    auditId: string,
    payload: {
      source: ObservationSource;
      event_id: string;
      device_id?: string | null;
      timestamp?: string;
      bin_id: string;
      sku_id: string;
      observed_quantity: number;
      actor?: string;
      handling_unit_code?: string | null;
      notes?: string;
    },
  ) =>
    apiFetch<{
      id: string;
      auditId: string;
      eventId: string;
      source: ObservationSource;
      origin: DataOrigin;
      binCode: string;
      skuCode: string;
      observedQuantity: number;
      expectedInventoryMutated: boolean;
    }>(`/api/v1/audits/${encodeURIComponent(auditId)}/observations/events`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  importAuditCsv: (auditId: string, csv: string) =>
    apiFetch<{ importedCount: number; errors: string[] }>(
      `/api/v1/audits/${encodeURIComponent(auditId)}/observations/csv`,
      { method: 'POST', body: JSON.stringify({ csv }) },
    ),

  compareAudit: (auditId: string) =>
    apiFetch<{
      auditId: string;
      reconciliationMs: number;
      observedPositions: number;
      scopedPositions: number;
      coverageRatio: number;
      shortageCount: number;
      excessCount: number;
      matchCount: number;
      findings: AuditFinding[];
      expectedInventoryMutated: boolean;
    }>(`/api/v1/audits/${encodeURIComponent(auditId)}/compare`, { method: 'POST' }),

  submitFindingReview: (
    findingId: string,
    payload: {
      action: ResolutionAction;
      notes: string;
      assignedTo?: string;
      expectedCurrentState?: AuditFinding['state'];
    },
  ) =>
    apiFetch<{
      id: string;
      findingId: string;
      previousState: AuditFinding['state'];
      newState: AuditFinding['state'];
      expectedInventoryMutated: boolean;
      note: string;
    }>(`/api/v1/findings/${encodeURIComponent(findingId)}/reviews`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  authorizedAdjustment: (findingId: string, reason: string) =>
    apiFetch<{
      ok: boolean;
      previousQuantity: number;
      newQuantity: number;
      newRevision: number;
    }>(`/api/v1/findings/${encodeURIComponent(findingId)}/authorized-adjustment`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  createMission: (payload: {
    warehouseId: string;
    auditId: string | null;
    targetBinId: string;
    robotId?: string;
    startX?: number;
    startZ?: number;
  }) =>
    apiFetch<{
      id: string;
      code: string;
      warehouseId: string;
      auditId: string | null;
      robotId: string;
      targetBinId: string;
      targetBinCode: string;
      state: string;
      waypoints: RobotWaypoint[];
      travelDistanceMeters: number;
      expandedNodes: number;
    }>('/api/v1/missions', { method: 'POST', body: JSON.stringify(payload) }),

  updateMission: (
    missionId: string,
    payload: {
      state?: string;
      travelDistanceMeters?: number;
      elapsedSeconds?: number;
      mastHeightMeters?: number;
      simulatedObservation?: SimulatedSensorPayload | null;
    },
  ) =>
    apiFetch<{ ok: boolean }>(`/api/v1/missions/${encodeURIComponent(missionId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  listKnowledgeDocuments: () =>
    apiFetch<{
      documents: KnowledgeDocument[];
      provider: { configured: boolean; model: string };
      embeddingModel: string;
      embeddingDim: number;
    }>('/api/v1/knowledge/documents'),

  uploadKnowledgeDocument: (payload: {
    title: string;
    filename: string;
    category: string;
    mimeType: string;
    content: string;
    isBase64?: boolean;
  }) =>
    apiFetch<KnowledgeDocument>('/api/v1/knowledge/documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reindexKnowledgeDocument: (docId: string) =>
    apiFetch<KnowledgeDocument>(`/api/v1/knowledge/documents/${encodeURIComponent(docId)}/reindex`, {
      method: 'POST',
    }),

  queryKnowledge: (question: string) =>
    apiFetch<KnowledgeQueryResult>('/api/v1/knowledge/query', {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),

  explainFinding: (findingId: string, warehouseId: string) =>
    apiFetch<KnowledgeQueryResult>('/api/v1/knowledge/explain-finding', {
      method: 'POST',
      body: JSON.stringify({ findingId, warehouseId }),
    }),

  evaluateRepackaging: (payload: {
    warehouseId: string;
    name: string;
    itemLengthCm: number;
    itemWidthCm: number;
    itemHeightCm: number;
    itemWeightKg: number;
    quantity: number;
    fragile: boolean;
    maxCartonWeightKg: number;
    saveScenario: boolean;
  }) =>
    apiFetch<{ evaluation: RepackagingEvaluation; savedScenarioId: string | null }>(
      '/api/v1/optimization/repackaging',
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  getWarehouseOptimization: (warehouseId: string) =>
    apiFetch<{
      storage: {
        algorithm: string;
        overutilizedBinCount: number;
        averageUtilizationPct: number;
        proposals: StorageProposal[];
      };
      auditPriorities: AuditPriorityItem[];
      savedScenarios: OptimizationScenario[];
    }>(`/api/v1/optimization/warehouse/${encodeURIComponent(warehouseId)}`),

  saveOptimizationScenario: (payload: {
    warehouseId: string;
    scenarioType: 'REPACKAGING' | 'STORAGE' | 'AUDIT_PRIORITY';
    name: string;
    algorithmNote: string;
    inputJson: Record<string, unknown>;
    resultJson: Record<string, unknown>;
  }) =>
    apiFetch<{ id: string; status: string }>('/api/v1/optimization/scenarios', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  decideOptimizationScenario: (scenarioId: string, status: 'APPROVED' | 'REJECTED') =>
    apiFetch<{ ok: boolean; status: string }>(
      `/api/v1/optimization/scenarios/${encodeURIComponent(scenarioId)}`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
    ),

  getAnalytics: (warehouseId: string) =>
    apiFetch<{
      warehouseCode: string;
      operational: {
        auditsTotal: number;
        auditsCompleted: number;
        observedPositions: number;
        discrepanciesDetected: number;
        openFindings: number;
        quarantinedUnits: number;
      };
      synthetic: {
        auditsTotal: number;
        observedPositions: number;
        discrepanciesDetected: number;
        shortages: number;
        excesses: number;
        openFindings: number;
        missionsExecuted: number;
        totalTravelDistanceMeters: number;
      };
      reviewMetrics: {
        resolvedFindingsCount: number;
        averageTimeToResolveMinutes: number | null;
        totalReviewsRecorded: number;
      };
      knowledgeMetrics: {
        totalQueries: number;
        groundedAnswerPct: number | null;
      };
      findingsByType: Array<{ type: string; live: number; simulated: number }>;
    }>(`/api/v1/analytics/${encodeURIComponent(warehouseId)}`),

  acknowledgeNotification: (notificationId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/notifications/${encodeURIComponent(notificationId)}/acknowledge`, {
      method: 'POST',
    }),

  listEvents: (params?: { warehouseId?: string; category?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.warehouseId) qs.set('warehouseId', params.warehouseId);
    if (params?.category && params.category !== 'ALL') qs.set('category', params.category);
    if (params?.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<import('../domain/types').SystemEventItem[]>(`/api/v1/events${suffix}`);
  },

  resetDemo: () => apiFetch<{ ok: boolean; message: string }>('/api/v1/demo/reset', { method: 'POST' }),
};
