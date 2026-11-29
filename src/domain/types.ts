export type DataOrigin = 'LIVE' | 'SIMULATED';
export type UserRole = 'OPERATOR' | 'SUPERVISOR' | 'ADMIN';

export type ObservationSource =
  | 'MANUAL_COUNT'
  | 'HANDHELD_SCANNER'
  | 'CSV_IMPORT'
  | 'SIMULATED_AMR';

export type FindingType =
  | 'MISSING'
  | 'EXCESS'
  | 'MATCH'
  | 'UNREGISTERED_HU'
  | 'MISPLACED_HU'
  | 'INCORRECT_BIN_ASSOCIATION'
  | 'STALE_SNAPSHOT'
  | 'INCOMPLETE_COVERAGE';

export type FindingSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
export type FindingState = 'OPEN' | 'IN_REVIEW' | 'ESCALATED' | 'RESOLVED' | 'DISMISSED';

export type ResolutionAction =
  | 'ACKNOWLEDGE'
  | 'ASSIGN_INVESTIGATOR'
  | 'REQUEST_RECOUNT'
  | 'APPROVE_ADJUSTMENT_PROPOSAL'
  | 'ESCALATE_SUPERVISOR'
  | 'MARK_RESOLVED'
  | 'DISMISS_FALSE_POSITIVE';

export type AmrState =
  | 'IDLE'
  | 'MISSION_ASSIGNED'
  | 'PLANNING'
  | 'NAVIGATING'
  | 'ALIGNING'
  | 'MAST_EXTENDING'
  | 'SCANNING'
  | 'OBSERVATION_READY'
  | 'RETURNING'
  | 'COMPLETED'
  | 'PAUSED'
  | 'CANCELLED'
  | 'ERROR';

export type InspectionVerdict = 'PASS' | 'FAIL';
export type HandlingUnitStatus = 'AVAILABLE' | 'QUARANTINED' | 'IN_INSPECTION' | 'HOLD' | 'DISPATCHED';

export type MetricClassification =
  | 'MEASURED_OPERATIONAL'
  | 'MEASURED_SYNTHETIC'
  | 'MODELLED_ESTIMATE'
  | 'NOT_AVAILABLE';

export interface Warehouse {
  id: string;
  code: string;
  name: string;
  facilityLocation: string;
  widthMeters: number;
  depthMeters: number;
  dockX: number;
  dockZ: number;
  createdAt: string;
}

export interface Zone {
  id: string;
  warehouseId: string;
  code: string;
  name: string;
  zoneType: 'STORAGE' | 'RECEIVING' | 'QUARANTINE' | 'DISPATCH';
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface Rack {
  id: string;
  warehouseId: string;
  zoneId: string;
  code: string;
  aisle: string;
  posX: number;
  posZ: number;
  width: number;
  depth: number;
  levels: number;
  facing: 'NORTH' | 'SOUTH' | 'EAST' | 'WEST';
}

export interface Bin {
  id: string;
  warehouseId: string;
  zoneId: string;
  rackId: string;
  code: string;
  zoneCode: string;
  zoneType: Zone['zoneType'];
  rackCode: string;
  aisle: string;
  level: number;
  bay: number;
  posX: number;
  posY: number;
  posZ: number;
  width: number;
  height: number;
  depth: number;
  standoffX: number;
  standoffZ: number;
  capacityUnits: number;
  maxWeightKg: number;
  isQuarantine: boolean;
}

export interface Sku {
  id: string;
  code: string;
  name: string;
  category: string;
  barcode: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  weightKg: number;
  fragile: boolean;
  unitValueUsd: number | null;
}

export interface ExpectedInventoryRecord {
  id: string;
  warehouseId: string;
  binId: string;
  binCode: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  expectedQuantity: number;
  quarantinedQuantity: number;
  revision: number;
  lastCountedAt: string | null;
  updatedAt: string;
}

export interface HandlingUnit {
  id: string;
  huCode: string;
  barcode: string;
  warehouseId: string;
  binId: string | null;
  binCode: string | null;
  skuId: string;
  skuCode: string;
  skuName: string;
  quantity: number;
  status: HandlingUnitStatus;
  lotNumber: string;
  receivedAt: string;
  updatedAt: string;
}

export interface InventoryTransaction {
  id: string;
  warehouseId: string;
  binId: string | null;
  binCode: string | null;
  skuId: string;
  skuCode: string;
  handlingUnitId: string | null;
  transactionType:
    | 'RECEIPT'
    | 'PUTAWAY'
    | 'PICK'
    | 'TRANSFER'
    | 'TRANSFER_OUT'
    | 'QUARANTINE_MOVE'
    | 'AUTHORIZED_ADJUSTMENT'
    | 'INSPECTION_HOLD';
  quantityDelta: number;
  previousRevision: number;
  newRevision: number;
  actor: string;
  reason: string;
  origin: DataOrigin;
  createdAt: string;
}

export interface InspectionRecord {
  id: string;
  warehouseId: string;
  handlingUnitId: string;
  huCode: string;
  skuCode: string;
  binCode: string | null;
  verdict: InspectionVerdict;
  checklist: {
    packagingIntact: boolean;
    labelLegible: boolean;
    sealVerified: boolean;
    quantityMatchesManifest: boolean;
  };
  notes: string;
  evidenceRef: string | null;
  inspector: string;
  createdAt: string;
}

export interface AuditSession {
  id: string;
  code: string;
  warehouseId: string;
  warehouseCode: string;
  mode: DataOrigin;
  status: 'ACTIVE' | 'COMPARED' | 'CLOSED';
  scopeBinIds: string[];
  createdBy: string;
  notes: string;
  startedAt: string;
  completedAt: string | null;
  snapshotCount: number;
  observationCount: number;
  findingCount: number;
  openFindingCount: number;
}

export interface AuditSnapshot {
  id: string;
  auditId: string;
  warehouseId: string;
  binId: string;
  binCode: string;
  skuId: string;
  skuCode: string;
  expectedQuantity: number;
  inventoryRevision: number;
  capturedAt: string;
}

export interface StockObservation {
  id: string;
  auditId: string;
  warehouseId: string;
  eventId: string;
  source: ObservationSource;
  deviceId: string | null;
  binId: string;
  binCode: string;
  skuId: string;
  skuCode: string;
  observedQuantity: number;
  actor: string;
  handlingUnitCode: string | null;
  observedAt: string;
  notes: string | null;
  origin: DataOrigin;
}

export interface FindingReview {
  id: string;
  findingId: string;
  action: ResolutionAction;
  actor: string;
  actorRole: UserRole;
  notes: string;
  previousState: FindingState;
  newState: FindingState;
  createdAt: string;
}

export interface AuditFinding {
  id: string;
  auditId: string;
  auditCode: string;
  ruleId: string;
  warehouseId: string;
  warehouseCode: string;
  binId: string;
  binCode: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  handlingUnitCode: string | null;
  expectedQuantity: number;
  observedQuantity: number | null;
  discrepancy: number | null;
  findingType: FindingType;
  severity: FindingSeverity;
  priorityScore: number;
  state: FindingState;
  source: ObservationSource | 'SYSTEM';
  origin: DataOrigin;
  observationEventId: string | null;
  deviceId: string | null;
  assignedTo: string | null;
  supportingTransactionIds: string[];
  suggestedSteps: string[];
  detectedAt: string;
  resolvedAt: string | null;
  reviews: FindingReview[];
}

export interface RobotWaypoint {
  x: number;
  z: number;
  gridX: number;
  gridZ: number;
}

export interface SimulatedSensorPayload {
  eventId: string;
  source: 'SIMULATED_AMR';
  deviceId: string;
  timestamp: string;
  warehouseId: string;
  binId: string;
  binCode: string;
  skuId: string;
  skuCode: string;
  expectedQuantityAtScan: number;
  observedQuantity: number;
  actor: string;
  handlingUnitCode: string | null;
  mastHeightMeters: number;
  cameraLabelRead: string;
  submitted: boolean;
  submittedAuditId: string | null;
}

export interface RobotMission {
  id: string;
  code: string;
  warehouseId: string;
  auditId: string | null;
  robotId: string;
  targetBinId: string;
  targetBinCode: string;
  state: AmrState;
  waypoints: RobotWaypoint[];
  travelDistanceMeters: number;
  elapsedSeconds: number;
  mastHeightMeters: number;
  simulatedObservation: SimulatedSensorPayload | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeDocument {
  id: string;
  title: string;
  filename: string;
  category: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  status: 'UPLOADED' | 'PROCESSING' | 'INDEXED' | 'FAILED';
  chunkCount: number;
  embeddingModel: string;
  embeddingDim: number;
  errorMessage: string | null;
  uploadedBy: string;
  createdAt: string;
  indexedAt: string | null;
}

export interface KnowledgeCitation {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  filename: string;
  sectionHeading: string;
  lineStart: number;
  lineEnd: number;
  score: number;
  excerpt: string;
}

export interface KnowledgeQueryResult {
  id: string;
  question: string;
  mode: 'GEMINI_GROUNDED' | 'OFFLINE_RETRIEVAL';
  modelUsed: string | null;
  answer: string;
  confirmedEvidence: string[];
  retrievedGuidance: string[];
  hypotheses: string[];
  humanDecisionNote: string;
  insufficientEvidence: boolean;
  citations: KnowledgeCitation[];
  createdAt: string;
}

export interface OptimizationScenario {
  id: string;
  warehouseId: string;
  scenarioType: 'REPACKAGING' | 'STORAGE' | 'AUDIT_PRIORITY';
  name: string;
  algorithmNote: string;
  inputJson: Record<string, unknown>;
  resultJson: Record<string, unknown>;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  createdBy: string;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  warehouseId: string;
  dedupeKey: string;
  severity: FindingSeverity;
  title: string;
  message: string;
  entityType: 'FINDING' | 'INSPECTION' | 'MISSION' | 'DOCUMENT';
  entityId: string;
  acknowledged: boolean;
  acknowledgedBy: string | null;
  createdAt: string;
}

export interface SystemStatus {
  database:
    | 'SUPABASE_POSTGRES_CONNECTED'
    | 'POSTGRES_CONNECTED'
    | 'LOCAL_SQLITE_FALLBACK'
    | 'SQLITE_CONNECTED';
  databaseEngine?: 'postgresql' | 'sqlite3';
  supabaseConfigured?: boolean;
  realtimeTransport?: string;
  migrationsApplied: string[];
  ragProvider: 'GEMINI_CONFIGURED' | 'OFFLINE_RETRIEVAL_ONLY';
  llmModel: string;
  embeddingModel: string;
  embeddingDim: number;
  sourceRepositoryStatus: string;
  activeOperator: {
    actor: string;
    role: UserRole;
    authenticated: boolean;
    authMode: 'DEMO_SESSION' | 'PASSCODE_VERIFIED' | 'SUPABASE_JWT';
  };
}

export type SystemEventCategory =
  | 'AMR_STATUS'
  | 'BIN_INSPECTION'
  | 'ROLE_SWITCH'
  | 'AUDIT_EVENT'
  | 'OBSERVATION'
  | 'SAP_BRIDGE'
  | 'SYSTEM';

export interface SystemEventItem {
  id: string;
  warehouseId: string | null;
  warehouseCode: string | null;
  category: SystemEventCategory;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  detail: string;
  actor: string;
  actorRole: UserRole;
  entityRef: string | null;
  origin: DataOrigin;
  sapObject: string | null;
  createdAt: string;
}

export interface WarehouseDetailBundle {
  warehouse: Warehouse;
  zones: Zone[];
  racks: Rack[];
  bins: Bin[];
  skus: Sku[];
  inventory: ExpectedInventoryRecord[];
  handlingUnits: HandlingUnit[];
  transactions: InventoryTransaction[];
  inspections: InspectionRecord[];
  audits: AuditSession[];
  findings: AuditFinding[];
  missions: RobotMission[];
  notifications: NotificationItem[];
  recentEvents: SystemEventItem[];
}
