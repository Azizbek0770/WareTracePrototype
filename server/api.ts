import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import { getAppliedMigrations, getDb, resetDemoDatabase } from './db.js';
import {
  getRagProviderState,
  ingestKnowledgeDocument,
  listKnowledgeDocuments,
  queryKnowledgeBase,
  reindexKnowledgeDocument,
} from './ragService.js';
import { isValidStateTransition, runDeterministicReconciliation } from '../src/domain/reconciliation.js';
import { buildOccupancyGrid, findAStarPath } from '../src/domain/pathfinding.js';
import {
  evaluateRepackaging,
  evaluateStorageOptimization,
  prioritizeAuditTargets,
} from '../src/domain/optimization.js';
import { LOCAL_EMBEDDING_DIM, LOCAL_EMBEDDING_MODEL } from '../src/domain/ragChunker.js';
import type {
  AuditFinding,
  AuditSession,
  AuditSnapshot,
  Bin,
  DataOrigin,
  ExpectedInventoryRecord,
  FindingReview,
  HandlingUnit,
  InspectionRecord,
  InventoryTransaction,
  NotificationItem,
  ObservationSource,
  OptimizationScenario,
  Rack,
  ResolutionAction,
  RobotMission,
  Sku,
  StockObservation,
  SystemEventCategory,
  SystemEventItem,
  UserRole,
  Warehouse,
  WarehouseDetailBundle,
  Zone,
} from '../src/domain/types.js';

function recordSystemEvent(params: {
  warehouseId?: string | null;
  category: SystemEventCategory;
  severity?: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  detail: string;
  actor: string;
  actorRole: UserRole;
  entityRef?: string | null;
  origin?: DataOrigin;
  sapObject?: string | null;
}): void {
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO system_events (
        id, warehouse_id, category, severity, title, detail, actor, actor_role, entity_ref, origin, sap_object, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `evt-${crypto.randomUUID().slice(0, 8)}`,
      params.warehouseId ?? null,
      params.category,
      params.severity ?? 'INFO',
      params.title,
      params.detail,
      params.actor,
      params.actorRole,
      params.entityRef ?? null,
      params.origin ?? 'LIVE',
      params.sapObject ?? null,
      new Date().toISOString(),
    );
  } catch {
    // Non-blocking audit feed logging
  }
}

interface ActiveSession {
  token: string;
  actor: string;
  role: UserRole;
  authMode: 'DEMO_SESSION' | 'PASSCODE_VERIFIED';
  createdAt: string;
}

interface SessionTokenPayload {
  actor: string;
  role: UserRole;
  authMode: 'DEMO_SESSION' | 'PASSCODE_VERIFIED';
  createdAt: string;
  jti: string;
}

const VALID_ROLES = new Set<UserRole>(['OPERATOR', 'SUPERVISOR', 'ADMIN']);

function getSessionSigningSecret(): string {
  return (
    (process.env.WARETRACE_SESSION_SECRET || '').trim() ||
    (process.env.WARETRACE_SUPERVISOR_PASSCODE || '').trim() ||
    'waretrace-demo-session-signing-key-v1'
  );
}

function signSessionPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(payloadB64)
    .digest('base64url');
}

function createSession(
  actor: string,
  role: UserRole,
  authMode: 'DEMO_SESSION' | 'PASSCODE_VERIFIED',
): ActiveSession {
  const createdAt = new Date().toISOString();
  const payload: SessionTokenPayload = {
    actor,
    role,
    authMode,
    createdAt,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signSessionPayload(payloadB64);
  const token = `wt1.${payloadB64}.${signature}`;
  return {
    token,
    actor,
    role,
    authMode,
    createdAt,
  };
}

function verifySessionToken(token: string): ActiveSession | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'wt1') {
    return null;
  }
  const [, payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) {
    return null;
  }
  const expectedSig = signSessionPayload(payloadB64);
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<SessionTokenPayload>;
    if (
      typeof parsed.actor !== 'string' ||
      !parsed.actor ||
      !parsed.role ||
      !VALID_ROLES.has(parsed.role) ||
      (parsed.authMode !== 'DEMO_SESSION' && parsed.authMode !== 'PASSCODE_VERIFIED') ||
      typeof parsed.createdAt !== 'string'
    ) {
      return null;
    }
    const configuredPasscode = (process.env.WARETRACE_SUPERVISOR_PASSCODE || '').trim();
    if (
      configuredPasscode &&
      (parsed.role === 'SUPERVISOR' || parsed.role === 'ADMIN') &&
      parsed.authMode !== 'PASSCODE_VERIFIED'
    ) {
      return null;
    }
    return {
      token,
      actor: parsed.actor,
      role: parsed.role,
      authMode: parsed.authMode,
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

function getSessionFromReq(req: Request): ActiveSession | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  return verifySessionToken(token);
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const session = getSessionFromReq(req);
  if (!session) {
    res.status(401).json({
      error: 'Authentication required. Acquire an operator session token via POST /api/v1/auth/session before performing operational writes.',
    });
    return;
  }
  (req as Request & { operatorSession?: ActiveSession }).operatorSession = session;
  next();
}

function requireRole(roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession;
    if (!session || !roles.includes(session.role)) {
      res.status(403).json({
        error: `Authorization denied. Required role: ${roles.join(' or ')}; current role: ${session?.role ?? 'NONE'}.`,
      });
      return;
    }
    next();
  };
}

function loadWarehouseBundle(warehouseId: string): WarehouseDetailBundle | null {
  const db = getDb();
  const whRow = db
    .prepare('SELECT * FROM warehouses WHERE id = ? OR code = ?')
    .get(warehouseId, warehouseId) as Record<string, unknown> | undefined;
  if (!whRow) return null;

  const whId = String(whRow.id);
  const warehouse: Warehouse = {
    id: whId,
    code: String(whRow.code),
    name: String(whRow.name),
    facilityLocation: String(whRow.facility_location),
    widthMeters: Number(whRow.width_meters),
    depthMeters: Number(whRow.depth_meters),
    dockX: Number(whRow.dock_x),
    dockZ: Number(whRow.dock_z),
    createdAt: String(whRow.created_at),
  };

  const zones: Zone[] = (
    db.prepare('SELECT * FROM zones WHERE warehouse_id = ? ORDER BY code').all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    warehouseId: whId,
    code: String(r.code),
    name: String(r.name),
    zoneType: r.zone_type as Zone['zoneType'],
    minX: Number(r.min_x),
    maxX: Number(r.max_x),
    minZ: Number(r.min_z),
    maxZ: Number(r.max_z),
  }));

  const racks: Rack[] = (
    db.prepare('SELECT * FROM racks WHERE warehouse_id = ? ORDER BY code').all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    warehouseId: whId,
    zoneId: String(r.zone_id),
    code: String(r.code),
    aisle: String(r.aisle),
    posX: Number(r.pos_x),
    posZ: Number(r.pos_z),
    width: Number(r.width),
    depth: Number(r.depth),
    levels: Number(r.levels),
    facing: r.facing as Rack['facing'],
  }));

  const bins: Bin[] = (
    db
      .prepare(`
        SELECT b.*, z.code as zone_code, z.zone_type, r.code as rack_code
        FROM bins b
        JOIN zones z ON z.id = b.zone_id
        JOIN racks r ON r.id = b.rack_id
        WHERE b.warehouse_id = ?
        ORDER BY b.code
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    warehouseId: whId,
    zoneId: String(r.zone_id),
    rackId: String(r.rack_id),
    code: String(r.code),
    zoneCode: String(r.zone_code),
    zoneType: r.zone_type as Zone['zoneType'],
    rackCode: String(r.rack_code),
    aisle: String(r.aisle),
    level: Number(r.level),
    bay: Number(r.bay),
    posX: Number(r.pos_x),
    posY: Number(r.pos_y),
    posZ: Number(r.pos_z),
    width: Number(r.width),
    height: Number(r.height),
    depth: Number(r.depth),
    standoffX: Number(r.standoff_x),
    standoffZ: Number(r.standoff_z),
    capacityUnits: Number(r.capacity_units),
    maxWeightKg: Number(r.max_weight_kg),
    isQuarantine: Number(r.is_quarantine) === 1,
  }));

  const skus: Sku[] = (
    db.prepare('SELECT * FROM skus ORDER BY code').all() as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    code: String(r.code),
    name: String(r.name),
    category: String(r.category),
    barcode: String(r.barcode),
    lengthCm: Number(r.length_cm),
    widthCm: Number(r.width_cm),
    heightCm: Number(r.height_cm),
    weightKg: Number(r.weight_kg),
    fragile: Number(r.fragile) === 1,
    unitValueUsd: r.unit_value_usd === null ? null : Number(r.unit_value_usd),
  }));

  const inventory: ExpectedInventoryRecord[] = (
    db
      .prepare(`
        SELECT ei.*, b.code as bin_code, s.code as sku_code, s.name as sku_name
        FROM expected_inventory ei
        JOIN bins b ON b.id = ei.bin_id
        JOIN skus s ON s.id = ei.sku_id
        WHERE ei.warehouse_id = ?
        ORDER BY b.code, s.code
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    warehouseId: whId,
    binId: String(r.bin_id),
    binCode: String(r.bin_code),
    skuId: String(r.sku_id),
    skuCode: String(r.sku_code),
    skuName: String(r.sku_name),
    expectedQuantity: Number(r.expected_quantity),
    quarantinedQuantity: Number(r.quarantined_quantity),
    revision: Number(r.revision),
    lastCountedAt: r.last_counted_at ? String(r.last_counted_at) : null,
    updatedAt: String(r.updated_at),
  }));

  const handlingUnits: HandlingUnit[] = (
    db
      .prepare(`
        SELECT hu.*, b.code as bin_code, s.code as sku_code, s.name as sku_name
        FROM handling_units hu
        LEFT JOIN bins b ON b.id = hu.bin_id
        JOIN skus s ON s.id = hu.sku_id
        WHERE hu.warehouse_id = ?
        ORDER BY hu.updated_at DESC
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    huCode: String(r.hu_code),
    barcode: String(r.barcode),
    warehouseId: whId,
    binId: r.bin_id ? String(r.bin_id) : null,
    binCode: r.bin_code ? String(r.bin_code) : null,
    skuId: String(r.sku_id),
    skuCode: String(r.sku_code),
    skuName: String(r.sku_name),
    quantity: Number(r.quantity),
    status: r.status as HandlingUnit['status'],
    lotNumber: String(r.lot_number),
    receivedAt: String(r.received_at),
    updatedAt: String(r.updated_at),
  }));

  const transactions: InventoryTransaction[] = (
    db
      .prepare(`
        SELECT t.*, b.code as bin_code, s.code as sku_code
        FROM inventory_transactions t
        LEFT JOIN bins b ON b.id = t.bin_id
        JOIN skus s ON s.id = t.sku_id
        WHERE t.warehouse_id = ?
        ORDER BY t.created_at DESC
        LIMIT 80
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    warehouseId: whId,
    binId: r.bin_id ? String(r.bin_id) : null,
    binCode: r.bin_code ? String(r.bin_code) : null,
    skuId: String(r.sku_id),
    skuCode: String(r.sku_code),
    handlingUnitId: r.handling_unit_id ? String(r.handling_unit_id) : null,
    transactionType: r.transaction_type as InventoryTransaction['transactionType'],
    quantityDelta: Number(r.quantity_delta),
    previousRevision: Number(r.previous_revision),
    newRevision: Number(r.new_revision),
    actor: String(r.actor),
    reason: String(r.reason),
    origin: r.origin as DataOrigin,
    createdAt: String(r.created_at),
  }));

  const inspections: InspectionRecord[] = (
    db
      .prepare(`
        SELECT i.*, hu.hu_code, s.code as sku_code, b.code as bin_code
        FROM inspection_records i
        JOIN handling_units hu ON hu.id = i.handling_unit_id
        JOIN skus s ON s.id = hu.sku_id
        LEFT JOIN bins b ON b.id = hu.bin_id
        WHERE i.warehouse_id = ?
        ORDER BY i.created_at DESC
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    warehouseId: whId,
    handlingUnitId: String(r.handling_unit_id),
    huCode: String(r.hu_code),
    skuCode: String(r.sku_code),
    binCode: r.bin_code ? String(r.bin_code) : null,
    verdict: r.verdict as InspectionRecord['verdict'],
    checklist: JSON.parse(String(r.checklist_json)),
    notes: String(r.notes),
    evidenceRef: r.evidence_ref ? String(r.evidence_ref) : null,
    inspector: String(r.inspector),
    createdAt: String(r.created_at),
  }));

  const audits: AuditSession[] = (
    db
      .prepare(`
        SELECT a.*,
          (SELECT COUNT(*) FROM audit_snapshots s WHERE s.audit_id = a.id) as snapshot_count,
          (SELECT COUNT(*) FROM stock_observations o WHERE o.audit_id = a.id) as observation_count,
          (SELECT COUNT(*) FROM audit_findings f WHERE f.audit_id = a.id) as finding_count,
          (SELECT COUNT(*) FROM audit_findings f WHERE f.audit_id = a.id AND f.state IN ('OPEN','IN_REVIEW','ESCALATED')) as open_finding_count
        FROM audit_sessions a
        WHERE a.warehouse_id = ?
        ORDER BY a.started_at DESC
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    code: String(r.code),
    warehouseId: whId,
    warehouseCode: warehouse.code,
    mode: r.mode as DataOrigin,
    status: r.status as AuditSession['status'],
    scopeBinIds: JSON.parse(String(r.scope_bin_ids_json)),
    createdBy: String(r.created_by),
    notes: String(r.notes),
    startedAt: String(r.started_at),
    completedAt: r.completed_at ? String(r.completed_at) : null,
    snapshotCount: Number(r.snapshot_count),
    observationCount: Number(r.observation_count),
    findingCount: Number(r.finding_count),
    openFindingCount: Number(r.open_finding_count),
  }));

  const reviewRows = db
    .prepare(`
      SELECT fr.*
      FROM finding_reviews fr
      JOIN audit_findings af ON af.id = fr.finding_id
      WHERE af.warehouse_id = ?
      ORDER BY fr.created_at ASC
    `)
    .all(whId) as Array<Record<string, unknown>>;

  const reviewsByFinding = new Map<string, FindingReview[]>();
  for (const rr of reviewRows) {
    const fId = String(rr.finding_id);
    const list = reviewsByFinding.get(fId) ?? [];
    list.push({
      id: String(rr.id),
      findingId: fId,
      action: rr.action as ResolutionAction,
      actor: String(rr.actor),
      actorRole: rr.actor_role as UserRole,
      notes: String(rr.notes),
      previousState: rr.previous_state as AuditFinding['state'],
      newState: rr.new_state as AuditFinding['state'],
      createdAt: String(rr.created_at),
    });
    reviewsByFinding.set(fId, list);
  }

  const findings: AuditFinding[] = (
    db
      .prepare(`
        SELECT f.*, a.code as audit_code, b.code as bin_code, s.code as sku_code, s.name as sku_name
        FROM audit_findings f
        JOIN audit_sessions a ON a.id = f.audit_id
        JOIN bins b ON b.id = f.bin_id
        JOIN skus s ON s.id = f.sku_id
        WHERE f.warehouse_id = ?
        ORDER BY f.priority_score DESC, f.detected_at DESC
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    auditId: String(r.audit_id),
    auditCode: String(r.audit_code),
    ruleId: String(r.rule_id),
    warehouseId: whId,
    warehouseCode: warehouse.code,
    binId: String(r.bin_id),
    binCode: String(r.bin_code),
    skuId: String(r.sku_id),
    skuCode: String(r.sku_code),
    skuName: String(r.sku_name),
    handlingUnitCode: r.handling_unit_code ? String(r.handling_unit_code) : null,
    expectedQuantity: Number(r.expected_quantity),
    observedQuantity: r.observed_quantity === null ? null : Number(r.observed_quantity),
    discrepancy: r.discrepancy === null ? null : Number(r.discrepancy),
    findingType: r.finding_type as AuditFinding['findingType'],
    severity: r.severity as AuditFinding['severity'],
    priorityScore: Number(r.priority_score),
    state: r.state as AuditFinding['state'],
    source: r.source as AuditFinding['source'],
    origin: r.origin as DataOrigin,
    observationEventId: r.observation_event_id ? String(r.observation_event_id) : null,
    deviceId: r.device_id ? String(r.device_id) : null,
    assignedTo: r.assigned_to ? String(r.assigned_to) : null,
    supportingTransactionIds: JSON.parse(String(r.supporting_tx_ids_json)),
    suggestedSteps: JSON.parse(String(r.suggested_steps_json)),
    detectedAt: String(r.detected_at),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    reviews: reviewsByFinding.get(String(r.id)) ?? [],
  }));

  const missions: RobotMission[] = (
    db
      .prepare(`
        SELECT m.*, b.code as target_bin_code
        FROM robot_missions m
        JOIN bins b ON b.id = m.target_bin_id
        WHERE m.warehouse_id = ?
        ORDER BY m.created_at DESC
        LIMIT 30
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    code: String(r.code),
    warehouseId: whId,
    auditId: r.audit_id ? String(r.audit_id) : null,
    robotId: String(r.robot_id),
    targetBinId: String(r.target_bin_id),
    targetBinCode: String(r.target_bin_code),
    state: r.state as RobotMission['state'],
    waypoints: JSON.parse(String(r.waypoints_json)),
    travelDistanceMeters: Number(r.travel_distance_meters),
    elapsedSeconds: Number(r.elapsed_seconds),
    mastHeightMeters: Number(r.mast_height_meters),
    simulatedObservation: r.simulated_observation_json
      ? JSON.parse(String(r.simulated_observation_json))
      : null,
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));

  const notifications: NotificationItem[] = (
    db
      .prepare('SELECT * FROM notifications WHERE warehouse_id = ? ORDER BY created_at DESC LIMIT 40')
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    warehouseId: whId,
    dedupeKey: String(r.dedupe_key),
    severity: r.severity as NotificationItem['severity'],
    title: String(r.title),
    message: String(r.message),
    entityType: r.entity_type as NotificationItem['entityType'],
    entityId: String(r.entity_id),
    acknowledged: Number(r.acknowledged) === 1,
    acknowledgedBy: r.acknowledged_by ? String(r.acknowledged_by) : null,
    createdAt: String(r.created_at),
  }));

  const recentEvents: SystemEventItem[] = (
    db
      .prepare(`
        SELECT se.*, w.code as warehouse_code
        FROM system_events se
        LEFT JOIN warehouses w ON w.id = se.warehouse_id
        WHERE se.warehouse_id = ? OR se.warehouse_id IS NULL
        ORDER BY se.created_at DESC
        LIMIT 40
      `)
      .all(whId) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    warehouseId: r.warehouse_id ? String(r.warehouse_id) : null,
    warehouseCode: r.warehouse_code ? String(r.warehouse_code) : null,
    category: r.category as SystemEventCategory,
    severity: r.severity as SystemEventItem['severity'],
    title: String(r.title),
    detail: String(r.detail),
    actor: String(r.actor),
    actorRole: r.actor_role as UserRole,
    entityRef: r.entity_ref ? String(r.entity_ref) : null,
    origin: r.origin as DataOrigin,
    sapObject: r.sap_object ? String(r.sap_object) : null,
    createdAt: String(r.created_at),
  }));

  return {
    warehouse,
    zones,
    racks,
    bins,
    skus,
    inventory,
    handlingUnits,
    transactions,
    inspections,
    audits,
    findings,
    missions,
    notifications,
    recentEvents,
  };
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  // --- AUTH & OPERATOR SESSIONS ---
  router.post('/auth/session', (req, res) => {
    const { actor = 'Elena Rostova', role = 'SUPERVISOR', passcode } = req.body ?? {};
    const validRoles: UserRole[] = ['OPERATOR', 'SUPERVISOR', 'ADMIN'];
    const targetRole: UserRole = validRoles.includes(role) ? role : 'OPERATOR';
    const configuredPasscode = (process.env.WARETRACE_SUPERVISOR_PASSCODE || '').trim();

    let authMode: 'DEMO_SESSION' | 'PASSCODE_VERIFIED' = 'DEMO_SESSION';
    if (configuredPasscode && (targetRole === 'SUPERVISOR' || targetRole === 'ADMIN')) {
      if (passcode !== configuredPasscode) {
        res.status(403).json({
          error: 'Supervisor passcode required when WARETRACE_SUPERVISOR_PASSCODE is configured.',
        });
        return;
      }
      authMode = 'PASSCODE_VERIFIED';
    }

    const session = createSession(String(actor).trim() || 'Elena Rostova', targetRole, authMode);
    recordSystemEvent({
      warehouseId: null,
      category: 'ROLE_SWITCH',
      severity: 'INFO',
      title: `Session Role Switched → ${session.role}`,
      detail: `${session.actor} authenticated with ${session.role} privileges (${session.authMode}).`,
      actor: session.actor,
      actorRole: session.role,
      entityRef: session.role,
      origin: 'LIVE',
      sapObject: 'SU01 / Role Gate',
    });
    res.status(201).json({
      token: session.token,
      actor: session.actor,
      role: session.role,
      authMode: session.authMode,
    });
  });

  // --- LIVE AUDIT & SYSTEM EVENT FEED ---
  router.get('/events', (req, res) => {
    const db = getDb();
    const warehouseId = typeof req.query.warehouseId === 'string' && req.query.warehouseId.trim() ? req.query.warehouseId.trim() : null;
    const category = typeof req.query.category === 'string' && req.query.category.trim() ? req.query.category.trim() : null;
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 50));

    const clauses: string[] = [];
    const args: unknown[] = [];
    if (warehouseId) {
      clauses.push('(se.warehouse_id = ? OR se.warehouse_id IS NULL)');
      args.push(warehouseId);
    }
    if (category && category !== 'ALL') {
      clauses.push('se.category = ?');
      args.push(category);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    args.push(limit);

    const rows = db
      .prepare(`
        SELECT se.*, w.code as warehouse_code
        FROM system_events se
        LEFT JOIN warehouses w ON w.id = se.warehouse_id
        ${whereSql}
        ORDER BY se.created_at DESC
        LIMIT ?
      `)
      .all(...args) as Array<Record<string, unknown>>;

    res.json(
      rows.map((r) => ({
        id: String(r.id),
        warehouseId: r.warehouse_id ? String(r.warehouse_id) : null,
        warehouseCode: r.warehouse_code ? String(r.warehouse_code) : null,
        category: r.category as SystemEventCategory,
        severity: r.severity as SystemEventItem['severity'],
        title: String(r.title),
        detail: String(r.detail),
        actor: String(r.actor),
        actorRole: r.actor_role as UserRole,
        entityRef: r.entity_ref ? String(r.entity_ref) : null,
        origin: r.origin as DataOrigin,
        sapObject: r.sap_object ? String(r.sap_object) : null,
        createdAt: String(r.created_at),
      })),
    );
  });

  // --- SYSTEM STATUS ---
  router.get('/system/status', (req, res) => {
    const db = getDb();
    const rag = getRagProviderState();
    const session = getSessionFromReq(req);
    res.json({
      database: 'SQLITE_CONNECTED',
      migrationsApplied: getAppliedMigrations(db),
      ragProvider: rag.configured ? 'GEMINI_CONFIGURED' : 'OFFLINE_RETRIEVAL_ONLY',
      llmModel: rag.model,
      embeddingModel: LOCAL_EMBEDDING_MODEL,
      embeddingDim: LOCAL_EMBEDDING_DIM,
      sourceRepositoryStatus: 'STANDALONE_REFERENCE_IMPLEMENTATION',
      activeOperator: session
        ? {
            actor: session.actor,
            role: session.role,
            authenticated: true,
            authMode: session.authMode,
          }
        : {
            actor: 'Unauthenticated Viewer',
            role: 'OPERATOR',
            authenticated: false,
            authMode: 'DEMO_SESSION',
          },
    });
  });

  // --- WAREHOUSES & BUNDLE ---
  router.get('/warehouses', (_req, res) => {
    const db = getDb();
    const rows = db.prepare('SELECT * FROM warehouses ORDER BY code').all() as Array<Record<string, unknown>>;
    res.json(
      rows.map((r) => ({
        id: String(r.id),
        code: String(r.code),
        name: String(r.name),
        facilityLocation: String(r.facility_location),
        widthMeters: Number(r.width_meters),
        depthMeters: Number(r.depth_meters),
        dockX: Number(r.dock_x),
        dockZ: Number(r.dock_z),
        createdAt: String(r.created_at),
      })),
    );
  });

  router.get('/warehouses/:warehouseId/bundle', (req, res) => {
    const bundle = loadWarehouseBundle(req.params.warehouseId);
    if (!bundle) {
      res.status(404).json({ error: `Warehouse "${req.params.warehouseId}" not found.` });
      return;
    }
    res.json(bundle);
  });

  // --- RECEIVING & IDENTIFICATION ---
  router.post('/warehouses/:warehouseId/receiving/lookup', (req, res) => {
    const bundle = loadWarehouseBundle(req.params.warehouseId);
    if (!bundle) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }
    const rawCode = String(req.body?.code ?? '').trim();
    if (!rawCode) {
      res.status(400).json({ error: 'Enter a barcode, QR identifier, HU code, SKU code, or bin code.' });
      return;
    }
    const upper = rawCode.toUpperCase();
    const hu = bundle.handlingUnits.find(
      (h) => h.huCode.toUpperCase() === upper || h.barcode.toUpperCase() === upper,
    );
    const sku = bundle.skus.find(
      (s) => s.code.toUpperCase() === upper || s.barcode.toUpperCase() === upper,
    );
    const bin = bundle.bins.find((b) => b.code.toUpperCase() === upper || b.id === rawCode);

    if (!hu && !sku && !bin) {
      res.status(404).json({
        error: `No registered handling unit, SKU, or bin matched identifier "${rawCode}" in ${bundle.warehouse.code}.`,
      });
      return;
    }
    res.json({
      matchedType: hu ? 'HANDLING_UNIT' : sku ? 'SKU' : 'BIN',
      handlingUnit: hu ?? null,
      sku: sku ?? (hu ? bundle.skus.find((s) => s.id === hu.skuId) ?? null : null),
      bin: bin ?? (hu?.binId ? bundle.bins.find((b) => b.id === hu.binId) ?? null : null),
    });
  });

  router.post('/warehouses/:warehouseId/receiving/register', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const bundle = loadWarehouseBundle(req.params.warehouseId);
    if (!bundle) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }

    const { skuId, quantity, lotNumber, huCode } = req.body ?? {};
    const qty = Number(quantity);
    if (!skuId || !Number.isInteger(qty) || qty <= 0) {
      res.status(400).json({ error: 'Valid skuId and positive integer quantity are required.' });
      return;
    }
    const sku = bundle.skus.find((s) => s.id === skuId || s.code === skuId);
    if (!sku) {
      res.status(404).json({ error: `SKU "${skuId}" not found.` });
      return;
    }
    const rcvBin = bundle.bins.find((b) => b.zoneType === 'RECEIVING');
    if (!rcvBin) {
      res.status(422).json({ error: 'Warehouse has no configured receiving staging bin.' });
      return;
    }

    const now = new Date().toISOString();
    const id = `hu-${crypto.randomUUID().slice(0, 8)}`;
    const code = String(huCode || `HU-${bundle.warehouse.code.slice(0, 3)}-${Math.floor(2000 + Math.random() * 7999)}`).toUpperCase();
    const barcode = `QR-${code}`;

    try {
      const tx = db.transaction(() => {
        db.prepare(`
          INSERT INTO handling_units (id, hu_code, barcode, warehouse_id, bin_id, sku_id, quantity, status, lot_number, received_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'IN_INSPECTION', ?, ?, ?)
        `).run(id, code, barcode, bundle.warehouse.id, rcvBin.id, sku.id, qty, String(lotNumber || 'LOT-26-INB'), now, now);

        db.prepare(`
          INSERT INTO inventory_transactions (
            id, warehouse_id, bin_id, sku_id, handling_unit_id, transaction_type,
            quantity_delta, previous_revision, new_revision, actor, reason, origin, created_at
          ) VALUES (?, ?, ?, ?, ?, 'RECEIPT', ?, 0, 1, ?, ?, 'LIVE', ?)
        `).run(
          `tx-${crypto.randomUUID().slice(0, 8)}`,
          bundle.warehouse.id,
          rcvBin.id,
          sku.id,
          id,
          qty,
          session.actor,
          `Received HU ${code} at ${rcvBin.code} pending quality inspection`,
          now,
        );
      });
      tx();
      recordSystemEvent({
        warehouseId: bundle.warehouse.id,
        category: 'BIN_INSPECTION',
        severity: 'INFO',
        title: `Inbound Receipt — ${code} (${sku.code} ×${qty})`,
        detail: `${session.actor} staged ${code} on Receiving conveyor (${rcvBin.code}) pending SOP-QRN-02 inspection.`,
        actor: session.actor,
        actorRole: session.role,
        entityRef: code,
        origin: 'LIVE',
        sapObject: 'API_INBOUND_DELIVERY_SRV',
      });
      res.status(201).json({
        id,
        huCode: code,
        barcode,
        binId: rcvBin.id,
        binCode: rcvBin.code,
        skuId: sku.id,
        skuCode: sku.code,
        quantity: qty,
        status: 'IN_INSPECTION',
      });
    } catch (err) {
      res.status(409).json({
        error: err instanceof Error ? err.message : 'Failed to register handling unit.',
      });
    }
  });

  // --- INSPECTION & QUARANTINE ---
  router.post('/warehouses/:warehouseId/inspections', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const bundle = loadWarehouseBundle(req.params.warehouseId);
    if (!bundle) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }

    const { handlingUnitId, verdict, checklist, notes, evidenceRef, putawayBinId } = req.body ?? {};
    if (verdict !== 'PASS' && verdict !== 'FAIL') {
      res.status(400).json({ error: 'Inspection verdict must be PASS or FAIL.' });
      return;
    }
    const hu = bundle.handlingUnits.find((h) => h.id === handlingUnitId);
    if (!hu) {
      res.status(404).json({ error: `Handling unit "${handlingUnitId}" not found.` });
      return;
    }

    const qrnBin = bundle.bins.find((b) => b.isQuarantine);
    const targetBin =
      verdict === 'FAIL'
        ? qrnBin
        : bundle.bins.find((b) => b.id === putawayBinId && !b.isQuarantine) ??
          bundle.bins.find((b) => b.id === hu.binId) ??
          bundle.bins.find((b) => b.zoneType === 'STORAGE');

    if (!targetBin) {
      res.status(422).json({ error: 'No valid destination bin found for inspection transition.' });
      return;
    }

    const now = new Date().toISOString();
    const inspId = `insp-${crypto.randomUUID().slice(0, 8)}`;

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO inspection_records (id, warehouse_id, handling_unit_id, verdict, checklist_json, notes, evidence_ref, inspector, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        inspId,
        bundle.warehouse.id,
        hu.id,
        verdict,
        JSON.stringify(
          checklist ?? {
            packagingIntact: verdict === 'PASS',
            labelLegible: true,
            sealVerified: verdict === 'PASS',
            quantityMatchesManifest: true,
          },
        ),
        String(notes || '').trim() || (verdict === 'PASS' ? 'Passed receiving checklist.' : 'Failed quality checklist; moved to quarantine.'),
        evidenceRef ? String(evidenceRef) : null,
        session.actor,
        now,
      );

      if (verdict === 'FAIL') {
        // Move to Quarantine Cage; NEVER add to available expected_quantity
        db.prepare(`
          UPDATE handling_units SET status = 'QUARANTINED', bin_id = ?, updated_at = ? WHERE id = ?
        `).run(targetBin.id, now, hu.id);

        const existingQrn = db
          .prepare('SELECT id, quarantined_quantity, revision FROM expected_inventory WHERE warehouse_id = ? AND bin_id = ? AND sku_id = ?')
          .get(bundle.warehouse.id, targetBin.id, hu.skuId) as
          | { id: string; quarantined_quantity: number; revision: number }
          | undefined;

        const prevRev = existingQrn?.revision ?? 0;
        const newRev = prevRev + 1;

        if (existingQrn) {
          db.prepare(`
            UPDATE expected_inventory SET quarantined_quantity = ?, revision = ?, updated_at = ? WHERE id = ?
          `).run(existingQrn.quarantined_quantity + hu.quantity, newRev, now, existingQrn.id);
        } else {
          db.prepare(`
            INSERT INTO expected_inventory (id, warehouse_id, bin_id, sku_id, expected_quantity, quarantined_quantity, revision, last_counted_at, updated_at)
            VALUES (?, ?, ?, ?, 0, ?, 1, NULL, ?)
          `).run(`inv-${crypto.randomUUID().slice(0, 8)}`, bundle.warehouse.id, targetBin.id, hu.skuId, hu.quantity, now);
        }

        db.prepare(`
          INSERT INTO inventory_transactions (
            id, warehouse_id, bin_id, sku_id, handling_unit_id, transaction_type,
            quantity_delta, previous_revision, new_revision, actor, reason, origin, created_at
          ) VALUES (?, ?, ?, ?, ?, 'QUARANTINE_MOVE', ?, ?, ?, ?, ?, 'LIVE', ?)
        `).run(
          `tx-${crypto.randomUUID().slice(0, 8)}`,
          bundle.warehouse.id,
          targetBin.id,
          hu.skuId,
          hu.id,
          hu.quantity,
          prevRev,
          newRev,
          session.actor,
          `Quarantined HU ${hu.huCode}: ${String(notes || 'Failed inspection')}`,
          now,
        );

        db.prepare(`
          INSERT OR IGNORE INTO notifications (id, warehouse_id, dedupe_key, severity, title, message, entity_type, entity_id, acknowledged, created_at)
          VALUES (?, ?, ?, 'HIGH', ?, ?, 'INSPECTION', ?, 0, ?)
        `).run(
          `notif-${crypto.randomUUID().slice(0, 8)}`,
          bundle.warehouse.id,
          `quarantine:${hu.id}:${inspId}`,
          `Quarantine Hold — ${hu.huCode}`,
          `${hu.quantity} units of ${hu.skuCode} segregated into ${targetBin.code}. Excluded from normal available stock.`,
          inspId,
          now,
        );
      } else {
        // PASS: transition to AVAILABLE if coming from IN_INSPECTION (never silently release QUARANTINED without supervisor)
        if (hu.status === 'QUARANTINED' && session.role === 'OPERATOR') {
          throw new Error('Quarantined stock requires SUPERVISOR or ADMIN release authorization.');
        }
        db.prepare(`
          UPDATE handling_units SET status = 'AVAILABLE', bin_id = ?, updated_at = ? WHERE id = ?
        `).run(targetBin.id, now, hu.id);

        if (hu.status === 'IN_INSPECTION') {
          const existingInv = db
            .prepare('SELECT id, expected_quantity, revision FROM expected_inventory WHERE warehouse_id = ? AND bin_id = ? AND sku_id = ?')
            .get(bundle.warehouse.id, targetBin.id, hu.skuId) as
            | { id: string; expected_quantity: number; revision: number }
            | undefined;

          const prevRev = existingInv?.revision ?? 0;
          const newRev = prevRev + 1;
          if (existingInv) {
            db.prepare(`
              UPDATE expected_inventory SET expected_quantity = ?, revision = ?, updated_at = ? WHERE id = ?
            `).run(existingInv.expected_quantity + hu.quantity, newRev, now, existingInv.id);
          } else {
            db.prepare(`
              INSERT INTO expected_inventory (id, warehouse_id, bin_id, sku_id, expected_quantity, quarantined_quantity, revision, last_counted_at, updated_at)
              VALUES (?, ?, ?, ?, ?, 0, 1, NULL, ?)
            `).run(`inv-${crypto.randomUUID().slice(0, 8)}`, bundle.warehouse.id, targetBin.id, hu.skuId, hu.quantity, now);
          }

          db.prepare(`
            INSERT INTO inventory_transactions (
              id, warehouse_id, bin_id, sku_id, handling_unit_id, transaction_type,
              quantity_delta, previous_revision, new_revision, actor, reason, origin, created_at
            ) VALUES (?, ?, ?, ?, ?, 'PUTAWAY', ?, ?, ?, ?, ?, 'LIVE', ?)
          `).run(
            `tx-${crypto.randomUUID().slice(0, 8)}`,
            bundle.warehouse.id,
            targetBin.id,
            hu.skuId,
            hu.id,
            hu.quantity,
            prevRev,
            newRev,
            session.actor,
            `Inspection PASS putaway for ${hu.huCode} into ${targetBin.code}`,
            now,
          );
        }
      }
    });

    try {
      tx();
      recordSystemEvent({
        warehouseId: bundle.warehouse.id,
        category: 'BIN_INSPECTION',
        severity: verdict === 'FAIL' ? 'CRITICAL' : 'INFO',
        title: `Bin Inspection ${verdict} — ${targetBin.code} (${hu.huCode})`,
        detail: `${session.actor} recorded ${verdict} QA verdict for ${hu.skuCode} (${hu.quantity} units) routed to ${targetBin.code}.`,
        actor: session.actor,
        actorRole: session.role,
        entityRef: targetBin.code,
        origin: 'LIVE',
        sapObject: verdict === 'FAIL' ? 'QM01 / QALS' : 'API_WAREHOUSE_ORDER_TASK',
      });
      res.status(201).json({
        id: inspId,
        verdict,
        handlingUnitId: hu.id,
        huCode: hu.huCode,
        skuCode: hu.skuCode,
        quantity: hu.quantity,
        targetBinId: targetBin.id,
        targetBinCode: targetBin.code,
        targetAisle: targetBin.aisle,
      });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Inspection update blocked.' });
    }
  });

  // --- CONVEYOR PUTAWAY & INTER-BIN HU TRANSFER (REAL PERSISTED OPERATION FOR AMR-S02) ---
  router.post('/warehouses/:warehouseId/transfers', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const bundle = loadWarehouseBundle(req.params.warehouseId);
    if (!bundle) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }

    const { mode, skuId, quantity, lotNumber, huCode, handlingUnitId, targetBinId, notes } = req.body ?? {};
    const targetBin = bundle.bins.find((b) => b.id === targetBinId);
    if (!targetBin) {
      res.status(400).json({ error: 'Select a valid destination bin in this warehouse.' });
      return;
    }

    const now = new Date().toISOString();

    if (mode === 'RECEIVE_AND_PUTAWAY') {
      const sku = bundle.skus.find((s) => s.id === skuId);
      const qty = Math.floor(Number(quantity));
      if (!sku || !Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: 'Valid SKU and positive quantity are required.' });
        return;
      }

      const newHuId = `hu-${crypto.randomUUID().slice(0, 8)}`;
      const finalHuCode =
        typeof huCode === 'string' && huCode.trim()
          ? huCode.trim().toUpperCase()
          : `HU-${bundle.warehouse.code.slice(0, 3)}-${Math.floor(4000 + Math.random() * 5999)}`;
      const barcode = `QR-${finalHuCode}`;
      const newStatus = targetBin.isQuarantine ? 'QUARANTINED' : 'AVAILABLE';

      try {
        const tx = db.transaction(() => {
          db.prepare(`
            INSERT INTO handling_units (id, hu_code, barcode, warehouse_id, bin_id, sku_id, quantity, status, lot_number, received_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            newHuId,
            finalHuCode,
            barcode,
            bundle.warehouse.id,
            targetBin.id,
            sku.id,
            qty,
            newStatus,
            String(lotNumber || 'LOT-26-PUT').trim() || 'LOT-26-PUT',
            now,
            now,
          );

          const existingInv = db
            .prepare(
              'SELECT id, expected_quantity, quarantined_quantity, revision FROM expected_inventory WHERE warehouse_id = ? AND bin_id = ? AND sku_id = ?',
            )
            .get(bundle.warehouse.id, targetBin.id, sku.id) as
            | { id: string; expected_quantity: number; quarantined_quantity: number; revision: number }
            | undefined;

          const prevRev = existingInv?.revision ?? 0;
          const newRev = prevRev + 1;

          if (targetBin.isQuarantine) {
            if (existingInv) {
              db.prepare(
                'UPDATE expected_inventory SET quarantined_quantity = ?, revision = ?, updated_at = ? WHERE id = ?',
              ).run(existingInv.quarantined_quantity + qty, newRev, now, existingInv.id);
            } else {
              db.prepare(`
                INSERT INTO expected_inventory (id, warehouse_id, bin_id, sku_id, expected_quantity, quarantined_quantity, revision, last_counted_at, updated_at)
                VALUES (?, ?, ?, ?, 0, ?, 1, NULL, ?)
              `).run(`inv-${crypto.randomUUID().slice(0, 8)}`, bundle.warehouse.id, targetBin.id, sku.id, qty, now);
            }
          } else {
            if (existingInv) {
              db.prepare(
                'UPDATE expected_inventory SET expected_quantity = ?, revision = ?, updated_at = ? WHERE id = ?',
              ).run(existingInv.expected_quantity + qty, newRev, now, existingInv.id);
            } else {
              db.prepare(`
                INSERT INTO expected_inventory (id, warehouse_id, bin_id, sku_id, expected_quantity, quarantined_quantity, revision, last_counted_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 0, 1, NULL, ?)
              `).run(`inv-${crypto.randomUUID().slice(0, 8)}`, bundle.warehouse.id, targetBin.id, sku.id, qty, now);
            }
          }

          db.prepare(`
            INSERT INTO inventory_transactions (
              id, warehouse_id, bin_id, sku_id, handling_unit_id, transaction_type,
              quantity_delta, previous_revision, new_revision, actor, reason, origin, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LIVE', ?)
          `).run(
            `tx-${crypto.randomUUID().slice(0, 8)}`,
            bundle.warehouse.id,
            targetBin.id,
            sku.id,
            newHuId,
            targetBin.isQuarantine ? 'QUARANTINE_MOVE' : 'PUTAWAY',
            qty,
            prevRev,
            newRev,
            session.actor,
            String(notes || '').trim() || `Conveyor → AMR-S02 putaway of ${finalHuCode} into ${targetBin.code} (${targetBin.aisle})`,
            now,
          );
        });
        tx();

        recordSystemEvent({
          warehouseId: bundle.warehouse.id,
          category: 'AMR_STATUS',
          severity: 'INFO',
          title: `AMR-S02 Putaway — ${finalHuCode} → ${targetBin.code} (${targetBin.aisle})`,
          detail: `${session.actor} dispatched conveyor putaway of ${sku.code} ×${qty} into ${targetBin.code} (${targetBin.zoneCode}).`,
          actor: session.actor,
          actorRole: session.role,
          entityRef: targetBin.code,
          origin: 'LIVE',
          sapObject: 'API_WAREHOUSE_ORDER_TASK',
        });

        res.status(201).json({
          mode: 'RECEIVE_AND_PUTAWAY',
          handlingUnitId: newHuId,
          huCode: finalHuCode,
          skuId: sku.id,
          skuCode: sku.code,
          quantity: qty,
          sourceBinId: null,
          sourceBinCode: null,
          targetBinId: targetBin.id,
          targetBinCode: targetBin.code,
          targetAisle: targetBin.aisle,
          status: newStatus,
        });
        return;
      } catch (err) {
        res.status(409).json({
          error: err instanceof Error ? err.message : 'Failed to persist putaway transfer.',
        });
        return;
      }
    }

    if (mode === 'RELOCATE_HU') {
      const hu = bundle.handlingUnits.find((h) => h.id === handlingUnitId);
      if (!hu) {
        res.status(404).json({ error: `Handling unit "${handlingUnitId}" not found.` });
        return;
      }
      if (hu.binId === targetBin.id) {
        res.status(400).json({ error: `Handling unit ${hu.huCode} is already in bin ${targetBin.code}.` });
        return;
      }
      if (hu.status === 'QUARANTINED' && !targetBin.isQuarantine && session.role === 'OPERATOR') {
        res.status(403).json({ error: 'Releasing a QUARANTINED handling unit requires SUPERVISOR or ADMIN role.' });
        return;
      }

      const sourceBin = hu.binId ? bundle.bins.find((b) => b.id === hu.binId) ?? null : null;
      const nextStatus = targetBin.isQuarantine ? 'QUARANTINED' : 'AVAILABLE';

      try {
        const tx = db.transaction(() => {
          db.prepare('UPDATE handling_units SET bin_id = ?, status = ?, updated_at = ? WHERE id = ?').run(
            targetBin.id,
            nextStatus,
            now,
            hu.id,
          );

          // Decrement source bin expected/quarantined stock if HU was previously counted in source bin
          if (sourceBin && (hu.status === 'AVAILABLE' || hu.status === 'QUARANTINED')) {
            const srcInv = db
              .prepare(
                'SELECT id, expected_quantity, quarantined_quantity, revision FROM expected_inventory WHERE warehouse_id = ? AND bin_id = ? AND sku_id = ?',
              )
              .get(bundle.warehouse.id, sourceBin.id, hu.skuId) as
              | { id: string; expected_quantity: number; quarantined_quantity: number; revision: number }
              | undefined;
            if (srcInv) {
              const srcPrevRev = srcInv.revision;
              const srcNewRev = srcPrevRev + 1;
              if (hu.status === 'QUARANTINED') {
                db.prepare(
                  'UPDATE expected_inventory SET quarantined_quantity = ?, revision = ?, updated_at = ? WHERE id = ?',
                ).run(Math.max(0, srcInv.quarantined_quantity - hu.quantity), srcNewRev, now, srcInv.id);
              } else {
                db.prepare(
                  'UPDATE expected_inventory SET expected_quantity = ?, revision = ?, updated_at = ? WHERE id = ?',
                ).run(Math.max(0, srcInv.expected_quantity - hu.quantity), srcNewRev, now, srcInv.id);
              }
              db.prepare(`
                INSERT INTO inventory_transactions (
                  id, warehouse_id, bin_id, sku_id, handling_unit_id, transaction_type,
                  quantity_delta, previous_revision, new_revision, actor, reason, origin, created_at
                ) VALUES (?, ?, ?, ?, ?, 'TRANSFER_OUT', ?, ?, ?, ?, ?, 'LIVE', ?)
              `).run(
                `tx-${crypto.randomUUID().slice(0, 8)}`,
                bundle.warehouse.id,
                sourceBin.id,
                hu.skuId,
                hu.id,
                -hu.quantity,
                srcPrevRev,
                srcNewRev,
                session.actor,
                `Relocated ${hu.huCode} out of ${sourceBin.code} toward ${targetBin.code}`,
                now,
              );
            }
          }

          // Increment destination bin
          const dstInv = db
            .prepare(
              'SELECT id, expected_quantity, quarantined_quantity, revision FROM expected_inventory WHERE warehouse_id = ? AND bin_id = ? AND sku_id = ?',
            )
            .get(bundle.warehouse.id, targetBin.id, hu.skuId) as
            | { id: string; expected_quantity: number; quarantined_quantity: number; revision: number }
            | undefined;
          const dstPrevRev = dstInv?.revision ?? 0;
          const dstNewRev = dstPrevRev + 1;

          if (targetBin.isQuarantine) {
            if (dstInv) {
              db.prepare(
                'UPDATE expected_inventory SET quarantined_quantity = ?, revision = ?, updated_at = ? WHERE id = ?',
              ).run(dstInv.quarantined_quantity + hu.quantity, dstNewRev, now, dstInv.id);
            } else {
              db.prepare(`
                INSERT INTO expected_inventory (id, warehouse_id, bin_id, sku_id, expected_quantity, quarantined_quantity, revision, last_counted_at, updated_at)
                VALUES (?, ?, ?, ?, 0, ?, 1, NULL, ?)
              `).run(`inv-${crypto.randomUUID().slice(0, 8)}`, bundle.warehouse.id, targetBin.id, hu.skuId, hu.quantity, now);
            }
          } else {
            if (dstInv) {
              db.prepare(
                'UPDATE expected_inventory SET expected_quantity = ?, revision = ?, updated_at = ? WHERE id = ?',
              ).run(dstInv.expected_quantity + hu.quantity, dstNewRev, now, dstInv.id);
            } else {
              db.prepare(`
                INSERT INTO expected_inventory (id, warehouse_id, bin_id, sku_id, expected_quantity, quarantined_quantity, revision, last_counted_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 0, 1, NULL, ?)
              `).run(`inv-${crypto.randomUUID().slice(0, 8)}`, bundle.warehouse.id, targetBin.id, hu.skuId, hu.quantity, now);
            }
          }

          db.prepare(`
            INSERT INTO inventory_transactions (
              id, warehouse_id, bin_id, sku_id, handling_unit_id, transaction_type,
              quantity_delta, previous_revision, new_revision, actor, reason, origin, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LIVE', ?)
          `).run(
            `tx-${crypto.randomUUID().slice(0, 8)}`,
            bundle.warehouse.id,
            targetBin.id,
            hu.skuId,
            hu.id,
            targetBin.isQuarantine ? 'QUARANTINE_MOVE' : 'PUTAWAY',
            hu.quantity,
            dstPrevRev,
            dstNewRev,
            session.actor,
            String(notes || '').trim() ||
              `AMR-S02 relocated ${hu.huCode} from ${sourceBin?.code ?? 'Receiving'} to ${targetBin.code} (${targetBin.aisle})`,
            now,
          );
        });
        tx();

        recordSystemEvent({
          warehouseId: bundle.warehouse.id,
          category: 'AMR_STATUS',
          severity: 'INFO',
          title: `AMR-S02 Transfer — ${hu.huCode} (${sourceBin?.code ?? 'RCV'} → ${targetBin.code})`,
          detail: `${session.actor} relocated ${hu.huCode} (${hu.skuCode} ×${hu.quantity}) into ${targetBin.code} (${targetBin.aisle}).`,
          actor: session.actor,
          actorRole: session.role,
          entityRef: targetBin.code,
          origin: 'LIVE',
          sapObject: 'API_WAREHOUSE_ORDER_TASK',
        });

        res.status(200).json({
          mode: 'RELOCATE_HU',
          handlingUnitId: hu.id,
          huCode: hu.huCode,
          skuId: hu.skuId,
          skuCode: hu.skuCode,
          quantity: hu.quantity,
          sourceBinId: sourceBin?.id ?? null,
          sourceBinCode: sourceBin?.code ?? null,
          targetBinId: targetBin.id,
          targetBinCode: targetBin.code,
          targetAisle: targetBin.aisle,
          status: nextStatus,
        });
        return;
      } catch (err) {
        res.status(409).json({
          error: err instanceof Error ? err.message : 'Failed to relocate handling unit.',
        });
        return;
      }
    }

    res.status(400).json({ error: 'Transfer mode must be RECEIVE_AND_PUTAWAY or RELOCATE_HU.' });
  });

  // --- INVENTORY AUDITS & RECONCILIATION ---
  router.post('/audits', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const { warehouseId, mode = 'SIMULATED', scopeBinIds = [], notes = '' } = req.body ?? {};
    const bundle = loadWarehouseBundle(String(warehouseId || ''));
    if (!bundle) {
      res.status(404).json({ error: `Warehouse "${warehouseId}" not found.` });
      return;
    }

    const auditMode: DataOrigin = mode === 'LIVE' ? 'LIVE' : 'SIMULATED';
    const validBinIds = new Set(bundle.bins.map((b) => b.id));
    const requestedBins: string[] = Array.isArray(scopeBinIds) ? scopeBinIds.map(String) : [];
    for (const bId of requestedBins) {
      if (!validBinIds.has(bId)) {
        res.status(400).json({ error: `Unknown bin UUID "${bId}" for warehouse ${bundle.warehouse.code}.` });
        return;
      }
    }

    const now = new Date().toISOString();
    const auditId = `aud-${crypto.randomUUID().slice(0, 8)}`;
    const auditCode = `AUD-${auditMode === 'SIMULATED' ? 'SIM' : 'LIVE'}-${Math.floor(1000 + Math.random() * 8999)}`;

    const targetInventory =
      requestedBins.length > 0
        ? bundle.inventory.filter((inv) => requestedBins.includes(inv.binId))
        : bundle.inventory.filter((inv) => inv.expectedQuantity > 0);

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO audit_sessions (id, code, warehouse_id, mode, status, scope_bin_ids_json, created_by, notes, started_at, completed_at)
        VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, NULL)
      `).run(
        auditId,
        auditCode,
        bundle.warehouse.id,
        auditMode,
        JSON.stringify(requestedBins),
        session.actor,
        String(notes || `${auditMode} audit session`),
        now,
      );

      const insertSnap = db.prepare(`
        INSERT INTO audit_snapshots (id, audit_id, warehouse_id, bin_id, sku_id, expected_quantity, inventory_revision, captured_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const rec of targetInventory) {
        insertSnap.run(
          `snap-${crypto.randomUUID().slice(0, 8)}`,
          auditId,
          bundle.warehouse.id,
          rec.binId,
          rec.skuId,
          rec.expectedQuantity,
          rec.revision,
          now,
        );
      }
    });
    tx();

    recordSystemEvent({
      warehouseId: bundle.warehouse.id,
      category: 'AUDIT_EVENT',
      severity: 'INFO',
      title: `Audit Session Opened (${auditCode})`,
      detail: `${auditMode} audit snapshotted ${targetInventory.length} expected stock position(s) without mutating baseline.`,
      actor: session.actor,
      actorRole: session.role,
      entityRef: auditCode,
      origin: auditMode,
      sapObject: 'API_PHYSICAL_INVENTORY_DOC',
    });

    res.status(201).json({
      id: auditId,
      code: auditCode,
      warehouseId: bundle.warehouse.id,
      mode: auditMode,
      snapshotCount: targetInventory.length,
      startedAt: now,
    });
  });

  router.get('/audits/:auditId', (req, res) => {
    const db = getDb();
    const audit = db.prepare('SELECT * FROM audit_sessions WHERE id = ?').get(req.params.auditId) as
      | Record<string, unknown>
      | undefined;
    if (!audit) {
      res.status(404).json({ error: `Audit session "${req.params.auditId}" not found.` });
      return;
    }

    const snapshots: AuditSnapshot[] = (
      db
        .prepare(`
          SELECT s.*, b.code as bin_code, k.code as sku_code
          FROM audit_snapshots s
          JOIN bins b ON b.id = s.bin_id
          JOIN skus k ON k.id = s.sku_id
          WHERE s.audit_id = ?
          ORDER BY b.code, k.code
        `)
        .all(req.params.auditId) as Array<Record<string, unknown>>
    ).map((r) => ({
      id: String(r.id),
      auditId: String(r.audit_id),
      warehouseId: String(r.warehouse_id),
      binId: String(r.bin_id),
      binCode: String(r.bin_code),
      skuId: String(r.sku_id),
      skuCode: String(r.sku_code),
      expectedQuantity: Number(r.expected_quantity),
      inventoryRevision: Number(r.inventory_revision),
      capturedAt: String(r.captured_at),
    }));

    const observations: StockObservation[] = (
      db
        .prepare(`
          SELECT o.*, b.code as bin_code, k.code as sku_code
          FROM stock_observations o
          JOIN bins b ON b.id = o.bin_id
          JOIN skus k ON k.id = o.sku_id
          WHERE o.audit_id = ?
          ORDER BY o.observed_at DESC
        `)
        .all(req.params.auditId) as Array<Record<string, unknown>>
    ).map((r) => ({
      id: String(r.id),
      auditId: String(r.audit_id),
      warehouseId: String(r.warehouse_id),
      eventId: String(r.event_id),
      source: r.source as ObservationSource,
      deviceId: r.device_id ? String(r.device_id) : null,
      binId: String(r.bin_id),
      binCode: String(r.bin_code),
      skuId: String(r.sku_id),
      skuCode: String(r.sku_code),
      observedQuantity: Number(r.observed_quantity),
      actor: String(r.actor),
      handlingUnitCode: r.handling_unit_code ? String(r.handling_unit_code) : null,
      observedAt: String(r.observed_at),
      notes: r.notes ? String(r.notes) : null,
      origin: r.origin as DataOrigin,
    }));

    res.json({
      audit: {
        id: String(audit.id),
        code: String(audit.code),
        warehouseId: String(audit.warehouse_id),
        mode: audit.mode,
        status: audit.status,
        scopeBinIds: JSON.parse(String(audit.scope_bin_ids_json)),
        createdBy: String(audit.created_by),
        notes: String(audit.notes),
        startedAt: String(audit.started_at),
        completedAt: audit.completed_at ? String(audit.completed_at) : null,
      },
      snapshots,
      observations,
    });
  });

  // EXACT REQUIRED ENDPOINT: POST /api/v1/audits/{audit_id}/observations/events
  router.post('/audits/:auditId/observations/events', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const audit = db.prepare('SELECT * FROM audit_sessions WHERE id = ?').get(req.params.auditId) as
      | Record<string, unknown>
      | undefined;
    if (!audit) {
      res.status(404).json({ error: `Audit "${req.params.auditId}" not found.` });
      return;
    }
    if (audit.status === 'CLOSED') {
      res.status(409).json({ error: 'Cannot submit observation to a closed audit session.' });
      return;
    }

    const body = req.body ?? {};
    const source = String(body.source || '').toUpperCase() as ObservationSource;
    const validSources: ObservationSource[] = [
      'MANUAL_COUNT',
      'HANDHELD_SCANNER',
      'CSV_IMPORT',
      'SIMULATED_AMR',
    ];
    if (!validSources.includes(source)) {
      res.status(400).json({ error: `Unsupported observation source "${body.source}".` });
      return;
    }

    const eventId = String(body.event_id ?? body.eventId ?? '').trim();
    if (!eventId) {
      res.status(400).json({ error: 'Unique event_id is required to prevent duplicate submissions.' });
      return;
    }

    const binId = String(body.bin_id ?? body.binId ?? '').trim();
    const skuId = String(body.sku_id ?? body.skuId ?? '').trim();
    const observedQty = Number(body.observed_quantity ?? body.observedQuantity);
    if (!Number.isInteger(observedQty) || observedQty < 0) {
      res.status(400).json({ error: 'observed_quantity must be a non-negative integer.' });
      return;
    }

    const whId = String(audit.warehouse_id);
    const bin = db
      .prepare('SELECT id, code FROM bins WHERE (id = ? OR code = ?) AND warehouse_id = ?')
      .get(binId, binId, whId) as { id: string; code: string } | undefined;
    if (!bin) {
      res.status(404).json({ error: `Bin "${binId}" does not exist in this audit's warehouse.` });
      return;
    }

    const sku = db
      .prepare('SELECT id, code FROM skus WHERE id = ? OR code = ?')
      .get(skuId, skuId) as { id: string; code: string } | undefined;
    if (!sku) {
      res.status(404).json({ error: `SKU "${skuId}" not found.` });
      return;
    }

    // Deduplicate on event_id
    const dup = db
      .prepare('SELECT id FROM stock_observations WHERE event_id = ?')
      .get(eventId) as { id: string } | undefined;
    if (dup) {
      res.status(409).json({
        error: `Duplicate observation event_id "${eventId}" already recorded (observation ${dup.id}).`,
      });
      return;
    }

    const obsId = `obs-${crypto.randomUUID().slice(0, 8)}`;
    const observedAt = String(body.timestamp || body.observed_at || new Date().toISOString());
    const origin: DataOrigin = source === 'SIMULATED_AMR' || audit.mode === 'SIMULATED' ? 'SIMULATED' : 'LIVE';
    const actor = String(body.actor || session.actor);
    const deviceId = body.device_id ?? body.deviceId ? String(body.device_id ?? body.deviceId) : null;
    const huCode = body.handling_unit_code ?? body.handlingUnitCode ? String(body.handling_unit_code ?? body.handlingUnitCode) : null;
    const notes = body.notes ? String(body.notes) : null;

    db.prepare(`
      INSERT INTO stock_observations (
        id, audit_id, warehouse_id, event_id, source, device_id, bin_id, sku_id,
        observed_quantity, actor, handling_unit_code, observed_at, notes, origin
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      obsId,
      String(audit.id),
      whId,
      eventId,
      source,
      deviceId,
      bin.id,
      sku.id,
      observedQty,
      actor,
      huCode,
      observedAt,
      notes,
      origin,
    );

    recordSystemEvent({
      warehouseId: whId,
      category: 'OBSERVATION',
      severity: 'INFO',
      title: `Observation Ingested — ${bin.code} · ${sku.code} (Qty ${observedQty})`,
      detail: `${source} (${origin}) event ${eventId} persisted via Audit API. Expected inventory untouched.`,
      actor,
      actorRole: session.role,
      entityRef: bin.code,
      origin,
      sapObject: 'API_PHYSICAL_INVENTORY_DOC',
    });

    res.status(201).json({
      id: obsId,
      auditId: String(audit.id),
      eventId,
      source,
      origin,
      binId: bin.id,
      binCode: bin.code,
      skuId: sku.id,
      skuCode: sku.code,
      observedQuantity: observedQty,
      actor,
      expectedInventoryMutated: false,
    });
  });

  // CSV Batch Observation Import
  router.post('/audits/:auditId/observations/csv', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const audit = db.prepare('SELECT * FROM audit_sessions WHERE id = ?').get(req.params.auditId) as
      | Record<string, unknown>
      | undefined;
    if (!audit) {
      res.status(404).json({ error: 'Audit not found.' });
      return;
    }

    const csvText = String(req.body?.csv ?? '').trim();
    if (!csvText) {
      res.status(400).json({ error: 'CSV content is empty.' });
      return;
    }

    const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) {
      res.status(400).json({ error: 'CSV must include header row (bin_code,sku_code,observed_quantity[,handling_unit_code]) and at least one data row.' });
      return;
    }

    const whId = String(audit.warehouse_id);
    const inserted: string[] = [];
    const errors: string[] = [];

    const tx = db.transaction(() => {
      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(',').map((c) => c.trim());
        const [binCode, skuCode, qtyStr, huCode] = cols;
        const qty = Number(qtyStr);
        if (!binCode || !skuCode || !Number.isInteger(qty) || qty < 0) {
          errors.push(`Line ${i + 1}: invalid format "${lines[i]}".`);
          continue;
        }
        const bin = db
          .prepare('SELECT id FROM bins WHERE code = ? AND warehouse_id = ?')
          .get(binCode, whId) as { id: string } | undefined;
        const sku = db.prepare('SELECT id FROM skus WHERE code = ?').get(skuCode) as
          | { id: string }
          | undefined;
        if (!bin || !sku) {
          errors.push(`Line ${i + 1}: unknown bin "${binCode}" or SKU "${skuCode}".`);
          continue;
        }
        const obsId = `obs-${crypto.randomUUID().slice(0, 8)}`;
        const eventId = `csv-${String(audit.id)}-${binCode}-${skuCode}-${Date.now()}-${i}`;
        db.prepare(`
          INSERT INTO stock_observations (
            id, audit_id, warehouse_id, event_id, source, device_id, bin_id, sku_id,
            observed_quantity, actor, handling_unit_code, observed_at, notes, origin
          ) VALUES (?, ?, ?, ?, 'CSV_IMPORT', 'CSV-BATCH', ?, ?, ?, ?, ?, ?, 'Imported via CSV batch', ?)
        `).run(
          obsId,
          String(audit.id),
          whId,
          eventId,
          bin.id,
          sku.id,
          qty,
          session.actor,
          huCode || null,
          new Date().toISOString(),
          audit.mode === 'SIMULATED' ? 'SIMULATED' : 'LIVE',
        );
        inserted.push(obsId);
      }
    });
    tx();

    res.status(201).json({ importedCount: inserted.length, errors });
  });

  // Deterministic Reconciliation Comparison
  router.post('/audits/:auditId/compare', requireAuth, (req, res) => {
    const db = getDb();
    const audit = db.prepare('SELECT * FROM audit_sessions WHERE id = ?').get(req.params.auditId) as
      | Record<string, unknown>
      | undefined;
    if (!audit) {
      res.status(404).json({ error: `Audit "${req.params.auditId}" not found.` });
      return;
    }

    const whId = String(audit.warehouse_id);
    const bundle = loadWarehouseBundle(whId);
    if (!bundle) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }

    const snapshots: AuditSnapshot[] = (
      db
        .prepare(`
          SELECT s.*, b.code as bin_code, k.code as sku_code
          FROM audit_snapshots s
          JOIN bins b ON b.id = s.bin_id
          JOIN skus k ON k.id = s.sku_id
          WHERE s.audit_id = ?
        `)
        .all(req.params.auditId) as Array<Record<string, unknown>>
    ).map((r) => ({
      id: String(r.id),
      auditId: String(r.audit_id),
      warehouseId: whId,
      binId: String(r.bin_id),
      binCode: String(r.bin_code),
      skuId: String(r.sku_id),
      skuCode: String(r.sku_code),
      expectedQuantity: Number(r.expected_quantity),
      inventoryRevision: Number(r.inventory_revision),
      capturedAt: String(r.captured_at),
    }));

    const observations: StockObservation[] = (
      db
        .prepare(`
          SELECT o.*, b.code as bin_code, k.code as sku_code
          FROM stock_observations o
          JOIN bins b ON b.id = o.bin_id
          JOIN skus k ON k.id = o.sku_id
          WHERE o.audit_id = ?
        `)
        .all(req.params.auditId) as Array<Record<string, unknown>>
    ).map((r) => ({
      id: String(r.id),
      auditId: String(r.audit_id),
      warehouseId: whId,
      eventId: String(r.event_id),
      source: r.source as ObservationSource,
      deviceId: r.device_id ? String(r.device_id) : null,
      binId: String(r.bin_id),
      binCode: String(r.bin_code),
      skuId: String(r.sku_id),
      skuCode: String(r.sku_code),
      observedQuantity: Number(r.observed_quantity),
      actor: String(r.actor),
      handlingUnitCode: r.handling_unit_code ? String(r.handling_unit_code) : null,
      observedAt: String(r.observed_at),
      notes: r.notes ? String(r.notes) : null,
      origin: r.origin as DataOrigin,
    }));

    const txByBinSku: Record<string, string[]> = {};
    for (const t of bundle.transactions) {
      if (!t.binId) continue;
      const key = `${t.binId}::${t.skuId}`;
      txByBinSku[key] = txByBinSku[key] ?? [];
      if (txByBinSku[key].length < 5) txByBinSku[key].push(t.id);
    }

    const skuNamesById: Record<string, string> = {};
    for (const s of bundle.skus) skuNamesById[s.id] = s.name;
    const binCodesById: Record<string, string> = {};
    for (const b of bundle.bins) binCodesById[b.id] = b.code;

    const nowIso = new Date().toISOString();
    const t0 = performance.now();
    const summary = runDeterministicReconciliation({
      auditId: String(audit.id),
      auditCode: String(audit.code),
      warehouseId: whId,
      warehouseCode: bundle.warehouse.code,
      auditMode: audit.mode as DataOrigin,
      scopeBinIds: JSON.parse(String(audit.scope_bin_ids_json)),
      snapshots,
      observations,
      currentInventory: bundle.inventory,
      handlingUnits: bundle.handlingUnits,
      recentTransactionsByBinSku: txByBinSku,
      skuNamesById,
      binCodesById,
      nowIso,
    });
    const elapsedMs = Number((performance.now() - t0).toFixed(2));

    // Idempotently persist findings so repeated compare calls do not duplicate records or erase reviews
    const tx = db.transaction(() => {
      for (const draft of summary.findings) {
        const existing = db
          .prepare('SELECT id, state FROM audit_findings WHERE audit_id = ? AND bin_id = ? AND sku_id = ? AND finding_type = ?')
          .get(String(audit.id), draft.binId, draft.skuId, draft.findingType) as
          | { id: string; state: string }
          | undefined;

        if (existing) {
          if (existing.state === 'OPEN') {
            db.prepare(`
              UPDATE audit_findings
              SET expected_quantity = ?, observed_quantity = ?, discrepancy = ?, severity = ?,
                  priority_score = ?, source = ?, observation_event_id = ?, device_id = ?,
                  supporting_tx_ids_json = ?, suggested_steps_json = ?
              WHERE id = ?
            `).run(
              draft.expectedQuantity,
              draft.observedQuantity,
              draft.discrepancy,
              draft.severity,
              draft.priorityScore,
              draft.source,
              draft.observationEventId,
              draft.deviceId,
              JSON.stringify(draft.supportingTransactionIds),
              JSON.stringify(draft.suggestedSteps),
              existing.id,
            );
          }
        } else {
          const findingId = `fnd-${crypto.randomUUID().slice(0, 8)}`;
          db.prepare(`
            INSERT INTO audit_findings (
              id, audit_id, rule_id, warehouse_id, bin_id, sku_id, handling_unit_code,
              expected_quantity, observed_quantity, discrepancy, finding_type, severity,
              priority_score, state, source, origin, observation_event_id, device_id,
              assigned_to, supporting_tx_ids_json, suggested_steps_json, detected_at, resolved_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, NULL, ?, ?, ?, NULL)
          `).run(
            findingId,
            String(audit.id),
            draft.ruleId,
            whId,
            draft.binId,
            draft.skuId,
            draft.handlingUnitCode,
            draft.expectedQuantity,
            draft.observedQuantity,
            draft.discrepancy,
            draft.findingType,
            draft.severity,
            draft.priorityScore,
            draft.source,
            draft.origin,
            draft.observationEventId,
            draft.deviceId,
            JSON.stringify(draft.supportingTransactionIds),
            JSON.stringify(draft.suggestedSteps),
            nowIso,
          );

          if (draft.findingType !== 'INCOMPLETE_COVERAGE') {
            db.prepare(`
              INSERT OR IGNORE INTO notifications (
                id, warehouse_id, dedupe_key, severity, title, message, entity_type, entity_id, acknowledged, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, 'FINDING', ?, 0, ?)
            `).run(
              `notif-${crypto.randomUUID().slice(0, 8)}`,
              whId,
              `finding:${String(audit.id)}:${draft.binId}:${draft.skuId}:${draft.findingType}`,
              draft.severity,
              `${draft.findingType} at Bin ${draft.binCode} (${draft.skuCode})`,
              `Expected ${draft.expectedQuantity}, observed ${draft.observedQuantity ?? 'N/A'} (${draft.source} · ${draft.origin}). Variance ${draft.discrepancy ?? 'N/A'}.`,
              findingId,
              nowIso,
            );
          }
        }
      }

      db.prepare(`UPDATE audit_sessions SET status = 'COMPARED' WHERE id = ? AND status = 'ACTIVE'`).run(
        String(audit.id),
      );
    });
    tx();

    const updatedBundle = loadWarehouseBundle(whId);
    const auditFindings = updatedBundle?.findings.filter((f) => f.auditId === String(audit.id)) ?? [];

    const compareSession = (req as Request & { operatorSession?: ActiveSession }).operatorSession;
    recordSystemEvent({
      warehouseId: whId,
      category: 'AUDIT_EVENT',
      severity: summary.shortageCount > 0 || summary.excessCount > 0 ? 'WARNING' : 'INFO',
      title: `Deterministic Reconciliation Completed (${String(audit.code)})`,
      detail: `Compared ${summary.observedPositions}/${summary.scopedPositions} scoped position(s): ${summary.shortageCount} shortage(s), ${summary.excessCount} excess(es), ${summary.matchCount} match(es).`,
      actor: compareSession?.actor ?? 'System',
      actorRole: compareSession?.role ?? 'SUPERVISOR',
      entityRef: String(audit.code),
      origin: audit.mode === 'LIVE' ? 'LIVE' : 'SIMULATED',
      sapObject: 'MI07 / /SCWM/DIFF_ANALYZER',
    });

    res.json({
      auditId: String(audit.id),
      reconciliationMs: elapsedMs,
      observedPositions: summary.observedPositions,
      scopedPositions: summary.scopedPositions,
      coverageRatio: summary.coverageRatio,
      shortageCount: summary.shortageCount,
      excessCount: summary.excessCount,
      matchCount: summary.matchCount,
      findings: auditFindings,
      expectedInventoryMutated: false,
    });
  });

  // --- SUPERVISOR FINDING REVIEW & APPEND-ONLY HISTORY ---
  router.post('/findings/:findingId/reviews', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const finding = db.prepare('SELECT * FROM audit_findings WHERE id = ?').get(req.params.findingId) as
      | Record<string, unknown>
      | undefined;
    if (!finding) {
      res.status(404).json({ error: `Finding "${req.params.findingId}" not found.` });
      return;
    }

    const { action, notes, assignedTo, expectedCurrentState } = req.body ?? {};
    const validActions: ResolutionAction[] = [
      'ACKNOWLEDGE',
      'ASSIGN_INVESTIGATOR',
      'REQUEST_RECOUNT',
      'APPROVE_ADJUSTMENT_PROPOSAL',
      'ESCALATE_SUPERVISOR',
      'MARK_RESOLVED',
      'DISMISS_FALSE_POSITIVE',
    ];
    if (!validActions.includes(action)) {
      res.status(400).json({ error: `Invalid review action "${action}".` });
      return;
    }

    // Supervisor/Admin authorization gate on consequential resolution decisions
    const supervisorActions: ResolutionAction[] = [
      'APPROVE_ADJUSTMENT_PROPOSAL',
      'MARK_RESOLVED',
      'DISMISS_FALSE_POSITIVE',
    ];
    if (supervisorActions.includes(action) && session.role === 'OPERATOR') {
      res.status(403).json({
        error: `Action ${action} requires SUPERVISOR or ADMIN role. Switch to Supervisor role to finalize resolutions.`,
      });
      return;
    }

    const currentState = String(finding.state) as AuditFinding['state'];
    if (expectedCurrentState && expectedCurrentState !== currentState) {
      res.status(409).json({
        error: `Concurrent review conflict: finding state changed to ${currentState}. Refresh before submitting.`,
      });
      return;
    }

    const transition = isValidStateTransition(currentState, action);
    if (!transition.valid) {
      res.status(409).json({ error: transition.reason });
      return;
    }

    const cleanNotes = String(notes ?? '').trim();
    if (cleanNotes.length < 3) {
      res.status(400).json({ error: 'Provide investigation or decision notes (at least 3 characters).' });
      return;
    }

    const now = new Date().toISOString();
    const reviewId = `rev-${crypto.randomUUID().slice(0, 8)}`;

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO finding_reviews (id, finding_id, action, actor, actor_role, notes, previous_state, new_state, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        reviewId,
        String(finding.id),
        action,
        session.actor,
        session.role,
        cleanNotes,
        currentState,
        transition.nextState,
        now,
      );

      const resolvedAt =
        transition.nextState === 'RESOLVED' || transition.nextState === 'DISMISSED' ? now : null;
      const nextAssignee =
        action === 'ASSIGN_INVESTIGATOR' && assignedTo
          ? String(assignedTo)
          : finding.assigned_to
          ? String(finding.assigned_to)
          : session.actor;

      db.prepare(`
        UPDATE audit_findings
        SET state = ?, assigned_to = ?, resolved_at = COALESCE(?, resolved_at)
        WHERE id = ?
      `).run(transition.nextState, nextAssignee, resolvedAt, String(finding.id));
    });
    tx();

    recordSystemEvent({
      warehouseId: String(finding.warehouse_id),
      category: 'AUDIT_EVENT',
      severity: 'INFO',
      title: `Supervisor Review: ${action} (${currentState} → ${transition.nextState})`,
      detail: `${session.actor} (${session.role}) logged review decision: "${cleanNotes.slice(0, 120)}"`,
      actor: session.actor,
      actorRole: session.role,
      entityRef: String(finding.id),
      origin: finding.origin === 'LIVE' ? 'LIVE' : 'SIMULATED',
      sapObject: '/SCWM/DIFF_ANALYZER',
    });

    res.status(201).json({
      id: reviewId,
      findingId: String(finding.id),
      previousState: currentState,
      newState: transition.nextState,
      expectedInventoryMutated: false,
      note: 'Review recorded in append-only decision history. Expected stock remains unchanged unless an explicit authorized adjustment is posted.',
    });
  });

  // Optional Explicit Supervisor-Authorized Adjustment (separate transactional step, never silent)
  router.post(
    '/findings/:findingId/authorized-adjustment',
    requireAuth,
    requireRole(['SUPERVISOR', 'ADMIN']),
    (req, res) => {
      const db = getDb();
      const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
      const finding = db.prepare('SELECT * FROM audit_findings WHERE id = ?').get(req.params.findingId) as
        | Record<string, unknown>
        | undefined;
      if (!finding) {
        res.status(404).json({ error: 'Finding not found.' });
        return;
      }
      if (finding.origin === 'SIMULATED') {
        res.status(400).json({
          error: 'Simulated audit findings cannot directly rewrite LIVE expected inventory. Conduct a physical recount in a LIVE audit first.',
        });
        return;
      }
      const { reason } = req.body ?? {};
      if (!reason || String(reason).trim().length < 5) {
        res.status(400).json({ error: 'Explicit authorization reason (min 5 characters) is required.' });
        return;
      }
      if (finding.observed_quantity === null) {
        res.status(400).json({ error: 'Cannot adjust inventory from an incomplete coverage finding.' });
        return;
      }

      const now = new Date().toISOString();
      const inv = db
        .prepare('SELECT id, expected_quantity, revision FROM expected_inventory WHERE warehouse_id = ? AND bin_id = ? AND sku_id = ?')
        .get(String(finding.warehouse_id), String(finding.bin_id), String(finding.sku_id)) as
        | { id: string; expected_quantity: number; revision: number }
        | undefined;
      if (!inv) {
        res.status(404).json({ error: 'Matching expected inventory record not found.' });
        return;
      }

      const newQty = Number(finding.observed_quantity);
      const delta = newQty - inv.expected_quantity;

      const tx = db.transaction(() => {
        db.prepare(`
          UPDATE expected_inventory SET expected_quantity = ?, revision = ?, last_counted_at = ?, updated_at = ? WHERE id = ?
        `).run(newQty, inv.revision + 1, now, now, inv.id);

        db.prepare(`
          INSERT INTO inventory_transactions (
            id, warehouse_id, bin_id, sku_id, handling_unit_id, transaction_type,
            quantity_delta, previous_revision, new_revision, actor, reason, origin, created_at
          ) VALUES (?, ?, ?, ?, NULL, 'AUTHORIZED_ADJUSTMENT', ?, ?, ?, ?, ?, 'LIVE', ?)
        `).run(
          `tx-${crypto.randomUUID().slice(0, 8)}`,
          String(finding.warehouse_id),
          String(finding.bin_id),
          String(finding.sku_id),
          delta,
          inv.revision,
          inv.revision + 1,
          session.actor,
          `Authorized adjustment for finding ${String(finding.id)}: ${String(reason).trim()}`,
          now,
        );
      });
      tx();

      res.json({ ok: true, previousQuantity: inv.expected_quantity, newQuantity: newQty, newRevision: inv.revision + 1 });
    },
  );

  // --- ROBOT MISSIONS & A* PATH PLANNING ---
  router.post('/missions', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const { warehouseId, auditId = null, targetBinId, robotId = 'AMR-T01', startX, startZ } = req.body ?? {};

    const bundle = loadWarehouseBundle(String(warehouseId || ''));
    if (!bundle) {
      res.status(404).json({ error: `Warehouse "${warehouseId}" not found.` });
      return;
    }
    const targetBin = bundle.bins.find((b) => b.id === targetBinId || b.code === targetBinId);
    if (!targetBin) {
      res.status(404).json({ error: `Target bin "${targetBinId}" not found in ${bundle.warehouse.code}.` });
      return;
    }

    const grid = buildOccupancyGrid(bundle.warehouse, bundle.racks, 1.0, 0.35);
    const originPos = {
      x: typeof startX === 'number' ? startX : bundle.warehouse.dockX,
      z: typeof startZ === 'number' ? startZ : bundle.warehouse.dockZ,
    };
    const pathResult = findAStarPath(grid, originPos, {
      x: targetBin.standoffX,
      z: targetBin.standoffZ,
    });

    if (!pathResult.reachable) {
      res.status(422).json({
        error: pathResult.error || 'No navigable aisle route found to target bin.',
      });
      return;
    }

    const now = new Date().toISOString();
    const missionId = `msn-${crypto.randomUUID().slice(0, 8)}`;
    const missionCode = `MSN-SIM-${Math.floor(100 + Math.random() * 899)}`;

    db.prepare(`
      INSERT INTO robot_missions (
        id, code, warehouse_id, audit_id, robot_id, target_bin_id, state,
        waypoints_json, travel_distance_meters, elapsed_seconds, mast_height_meters,
        simulated_observation_json, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'MISSION_ASSIGNED', ?, ?, 0, 0.55, NULL, ?, ?, ?)
    `).run(
      missionId,
      missionCode,
      bundle.warehouse.id,
      auditId || null,
      String(robotId),
      targetBin.id,
      JSON.stringify(pathResult.waypoints),
      pathResult.totalDistanceMeters,
      session.actor,
      now,
      now,
    );

    recordSystemEvent({
      warehouseId: bundle.warehouse.id,
      category: 'AMR_STATUS',
      severity: 'INFO',
      title: `${String(robotId)} Mission Assigned → ${targetBin.code} (${missionCode})`,
      detail: `Planned ${pathResult.waypoints.length}-waypoint A* route (${pathResult.totalDistanceMeters.toFixed(1)}m) through ${targetBin.aisle}.`,
      actor: session.actor,
      actorRole: session.role,
      entityRef: targetBin.code,
      origin: 'SIMULATED',
      sapObject: 'EWM MFS Telegram',
    });

    res.status(201).json({
      id: missionId,
      code: missionCode,
      warehouseId: bundle.warehouse.id,
      auditId: auditId || null,
      robotId: String(robotId),
      targetBinId: targetBin.id,
      targetBinCode: targetBin.code,
      state: 'MISSION_ASSIGNED',
      waypoints: pathResult.waypoints,
      travelDistanceMeters: pathResult.totalDistanceMeters,
      expandedNodes: pathResult.expandedNodes,
      createdAt: now,
    });
  });

  router.patch('/missions/:missionId', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const existing = db
      .prepare(`
        SELECT m.id, m.code, m.warehouse_id, m.robot_id, m.state as prev_state, b.code as bin_code
        FROM robot_missions m
        JOIN bins b ON b.id = m.target_bin_id
        WHERE m.id = ?
      `)
      .get(req.params.missionId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Robot mission not found.' });
      return;
    }
    const { state, travelDistanceMeters, elapsedSeconds, mastHeightMeters, simulatedObservation } = req.body ?? {};
    db.prepare(`
      UPDATE robot_missions
      SET state = COALESCE(?, state),
          travel_distance_meters = COALESCE(?, travel_distance_meters),
          elapsed_seconds = COALESCE(?, elapsed_seconds),
          mast_height_meters = COALESCE(?, mast_height_meters),
          simulated_observation_json = COALESCE(?, simulated_observation_json),
          updated_at = ?
      WHERE id = ?
    `).run(
      state ?? null,
      typeof travelDistanceMeters === 'number' ? travelDistanceMeters : null,
      typeof elapsedSeconds === 'number' ? elapsedSeconds : null,
      typeof mastHeightMeters === 'number' ? mastHeightMeters : null,
      simulatedObservation !== undefined ? JSON.stringify(simulatedObservation) : null,
      new Date().toISOString(),
      req.params.missionId,
    );

    if (state && String(state) !== String(existing.prev_state)) {
      recordSystemEvent({
        warehouseId: String(existing.warehouse_id),
        category: 'AMR_STATUS',
        severity: state === 'OBSERVATION_READY' ? 'WARNING' : 'INFO',
        title: `${String(existing.robot_id)} State → ${String(state)} (${String(existing.bin_code)})`,
        detail: `Mission ${String(existing.code)} transitioned ${String(existing.prev_state)} → ${String(state)}${typeof mastHeightMeters === 'number' ? ` · Mast ${mastHeightMeters.toFixed(2)}m` : ''}.`,
        actor: String(existing.robot_id),
        actorRole: session.role,
        entityRef: String(existing.bin_code),
        origin: 'SIMULATED',
        sapObject: 'EWM MFS Telegram',
      });
    }
    res.json({ ok: true });
  });

  // --- KNOWLEDGE INTELLIGENCE (RAG) ---
  router.get('/knowledge/documents', (_req, res) => {
    res.json({
      documents: listKnowledgeDocuments(getDb()),
      provider: getRagProviderState(),
      embeddingModel: LOCAL_EMBEDDING_MODEL,
      embeddingDim: LOCAL_EMBEDDING_DIM,
    });
  });

  router.post('/knowledge/documents', requireAuth, (req, res) => {
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const { title, filename, category, mimeType, content, isBase64 } = req.body ?? {};
    if (!filename || !content) {
      res.status(400).json({ error: 'filename and document content are required.' });
      return;
    }
    const result = ingestKnowledgeDocument(getDb(), {
      title: String(title || filename),
      filename: String(filename),
      category: String(category || 'Warehouse SOP'),
      mimeType: String(mimeType || 'text/markdown'),
      content: String(content),
      isBase64: Boolean(isBase64),
      uploadedBy: session.actor,
    });
    res.status(result.status).json(result.ok ? result.document : { error: result.error, document: result.document });
  });

  router.post('/knowledge/documents/:docId/reindex', requireAuth, (req, res) => {
    const result = reindexKnowledgeDocument(getDb(), req.params.docId);
    res.status(result.status).json(result.ok ? result.document : { error: result.error });
  });

  router.post('/knowledge/query', async (req, res) => {
    const question = String(req.body?.question ?? '').trim();
    if (!question) {
      res.status(400).json({ error: 'Enter a procedural question to search indexed warehouse SOPs.' });
      return;
    }
    try {
      const result = await queryKnowledgeBase(getDb(), question, null);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Knowledge query failed.' });
    }
  });

  router.post('/knowledge/explain-finding', async (req, res) => {
    const findingId = String(req.body?.findingId ?? '').trim();
    const warehouseId = String(req.body?.warehouseId ?? '').trim();
    const bundle = loadWarehouseBundle(warehouseId || 'wh-rix-demo-0001');
    const finding = bundle?.findings.find((f) => f.id === findingId);
    if (!finding) {
      res.status(404).json({ error: `Finding "${findingId}" not found.` });
      return;
    }

    const question = `Explain the standard investigation procedure for ${finding.findingType} discrepancy of ${finding.discrepancy ?? 'unknown'} units of ${finding.skuCode} at bin ${finding.binCode} observed via ${finding.source}.`;
    try {
      const result = await queryKnowledgeBase(getDb(), question, finding);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to explain finding.' });
    }
  });

  // --- OPTIMIZATION LABORATORY ---
  router.post('/optimization/repackaging', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const {
      warehouseId = 'wh-rix-demo-0001',
      name = 'Repackaging Evaluation',
      itemLengthCm,
      itemWidthCm,
      itemHeightCm,
      itemWeightKg,
      quantity,
      fragile = false,
      maxCartonWeightKg = 25,
      saveScenario = false,
    } = req.body ?? {};

    const evaluation = evaluateRepackaging({
      itemLengthCm: Number(itemLengthCm),
      itemWidthCm: Number(itemWidthCm),
      itemHeightCm: Number(itemHeightCm),
      itemWeightKg: Number(itemWeightKg),
      quantity: Number(quantity),
      fragile: Boolean(fragile),
      maxCartonWeightKg: Number(maxCartonWeightKg),
    });

    if (!evaluation.valid) {
      res.status(400).json({ error: evaluation.validationError, evaluation });
      return;
    }

    let savedId: string | null = null;
    if (saveScenario) {
      savedId = `opt-${crypto.randomUUID().slice(0, 8)}`;
      db.prepare(`
        INSERT INTO optimization_scenarios (id, warehouse_id, scenario_type, name, algorithm_note, input_json, result_json, status, created_by, created_at)
        VALUES (?, ?, 'REPACKAGING', ?, ?, ?, ?, 'PROPOSED', ?, ?)
      `).run(
        savedId,
        String(warehouseId),
        String(name),
        evaluation.algorithmDisclaimer,
        JSON.stringify({ itemLengthCm, itemWidthCm, itemHeightCm, itemWeightKg, quantity, fragile, maxCartonWeightKg }),
        JSON.stringify(evaluation),
        session.actor,
        new Date().toISOString(),
      );
    }

    res.json({ evaluation, savedScenarioId: savedId });
  });

  router.get('/optimization/warehouse/:warehouseId', (req, res) => {
    const db = getDb();
    const bundle = loadWarehouseBundle(req.params.warehouseId);
    if (!bundle) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }

    const storage = evaluateStorageOptimization(
      bundle.bins,
      bundle.inventory,
      bundle.warehouse.dockX,
      bundle.warehouse.dockZ,
    );
    const auditPriorities = prioritizeAuditTargets(
      bundle.bins,
      bundle.inventory,
      bundle.skus,
      bundle.findings,
      bundle.warehouse.dockX,
      bundle.warehouse.dockZ,
    );

    const savedRows = db
      .prepare('SELECT * FROM optimization_scenarios WHERE warehouse_id = ? ORDER BY created_at DESC LIMIT 20')
      .all(bundle.warehouse.id) as Array<Record<string, unknown>>;

    const savedScenarios: OptimizationScenario[] = savedRows.map((r) => ({
      id: String(r.id),
      warehouseId: bundle.warehouse.id,
      scenarioType: r.scenario_type as OptimizationScenario['scenarioType'],
      name: String(r.name),
      algorithmNote: String(r.algorithm_note),
      inputJson: JSON.parse(String(r.input_json)),
      resultJson: JSON.parse(String(r.result_json)),
      status: r.status as OptimizationScenario['status'],
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
    }));

    res.json({ storage, auditPriorities, savedScenarios });
  });

  router.post('/optimization/scenarios', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const { warehouseId, scenarioType, name, algorithmNote, inputJson, resultJson } = req.body ?? {};
    const id = `opt-${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(`
      INSERT INTO optimization_scenarios (id, warehouse_id, scenario_type, name, algorithm_note, input_json, result_json, status, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'PROPOSED', ?, ?)
    `).run(
      id,
      String(warehouseId),
      String(scenarioType || 'STORAGE'),
      String(name || 'Optimization Proposal'),
      String(algorithmNote || 'Heuristic proposal requiring supervisor approval'),
      JSON.stringify(inputJson ?? {}),
      JSON.stringify(resultJson ?? {}),
      session.actor,
      new Date().toISOString(),
    );
    res.status(201).json({ id, status: 'PROPOSED' });
  });

  router.patch(
    '/optimization/scenarios/:scenarioId',
    requireAuth,
    requireRole(['SUPERVISOR', 'ADMIN']),
    (req, res) => {
      const db = getDb();
      const status = req.body?.status;
      if (status !== 'APPROVED' && status !== 'REJECTED') {
        res.status(400).json({ error: 'Status must be APPROVED or REJECTED.' });
        return;
      }
      const info = db
        .prepare('UPDATE optimization_scenarios SET status = ? WHERE id = ?')
        .run(status, req.params.scenarioId);
      if (info.changes === 0) {
        res.status(404).json({ error: 'Scenario not found.' });
        return;
      }
      res.json({ ok: true, status });
    },
  );

  // --- ANALYTICS & BUSINESS IMPACT ---
  router.get('/analytics/:warehouseId', (req, res) => {
    const db = getDb();
    const bundle = loadWarehouseBundle(req.params.warehouseId);
    if (!bundle) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }

    const whId = bundle.warehouse.id;
    const obsRows = db
      .prepare('SELECT origin, source FROM stock_observations WHERE warehouse_id = ?')
      .all(whId) as Array<{ origin: DataOrigin; source: string }>;

    const liveAudits = bundle.audits.filter((a) => a.mode === 'LIVE');
    const simAudits = bundle.audits.filter((a) => a.mode === 'SIMULATED');
    const liveFindings = bundle.findings.filter((f) => f.origin === 'LIVE');
    const simFindings = bundle.findings.filter((f) => f.origin === 'SIMULATED');

    const resolvedFindings = bundle.findings.filter((f) => f.resolvedAt !== null);
    let avgReviewMinutes: number | null = null;
    if (resolvedFindings.length > 0) {
      const totalMins = resolvedFindings.reduce((acc, f) => {
        const diff = Math.max(0.1, (Date.parse(f.resolvedAt!) - Date.parse(f.detectedAt)) / 60000);
        return acc + diff;
      }, 0);
      avgReviewMinutes = Number((totalMins / resolvedFindings.length).toFixed(1));
    }

    const totalMissionDistance = Number(
      bundle.missions.reduce((acc, m) => acc + m.travelDistanceMeters, 0).toFixed(2),
    );

    const kbStats = db
      .prepare(`
        SELECT COUNT(*) as total,
               SUM(CASE WHEN insufficient_evidence = 0 AND citation_count > 0 THEN 1 ELSE 0 END) as grounded
        FROM kb_queries
      `)
      .get() as { total: number; grounded: number | null };

    const groundedPct =
      kbStats.total > 0 ? Number((((kbStats.grounded ?? 0) / kbStats.total) * 100).toFixed(1)) : null;

    res.json({
      warehouseCode: bundle.warehouse.code,
      operational: {
        auditsTotal: liveAudits.length,
        auditsCompleted: liveAudits.filter((a) => a.status !== 'ACTIVE').length,
        observedPositions: obsRows.filter((o) => o.origin === 'LIVE').length,
        discrepanciesDetected: liveFindings.filter((f) => f.findingType === 'MISSING' || f.findingType === 'EXCESS').length,
        openFindings: liveFindings.filter((f) => f.state === 'OPEN' || f.state === 'IN_REVIEW' || f.state === 'ESCALATED').length,
        quarantinedUnits: bundle.inventory.reduce((acc, i) => acc + i.quarantinedQuantity, 0),
      },
      synthetic: {
        auditsTotal: simAudits.length,
        observedPositions: obsRows.filter((o) => o.origin === 'SIMULATED').length,
        discrepanciesDetected: simFindings.filter((f) => f.findingType === 'MISSING' || f.findingType === 'EXCESS').length,
        shortages: simFindings.filter((f) => f.findingType === 'MISSING').length,
        excesses: simFindings.filter((f) => f.findingType === 'EXCESS').length,
        openFindings: simFindings.filter((f) => f.state === 'OPEN' || f.state === 'IN_REVIEW' || f.state === 'ESCALATED').length,
        missionsExecuted: bundle.missions.length,
        totalTravelDistanceMeters: totalMissionDistance,
      },
      reviewMetrics: {
        resolvedFindingsCount: resolvedFindings.length,
        averageTimeToResolveMinutes: avgReviewMinutes,
        totalReviewsRecorded: bundle.findings.reduce((acc, f) => acc + f.reviews.length, 0),
      },
      knowledgeMetrics: {
        totalQueries: kbStats.total,
        groundedAnswerPct: groundedPct,
      },
      findingsByType: [
        { type: 'MISSING', live: liveFindings.filter((f) => f.findingType === 'MISSING').length, simulated: simFindings.filter((f) => f.findingType === 'MISSING').length },
        { type: 'EXCESS', live: liveFindings.filter((f) => f.findingType === 'EXCESS').length, simulated: simFindings.filter((f) => f.findingType === 'EXCESS').length },
        { type: 'MISPLACED_HU', live: liveFindings.filter((f) => f.findingType === 'MISPLACED_HU').length, simulated: simFindings.filter((f) => f.findingType === 'MISPLACED_HU').length },
        { type: 'STALE_SNAPSHOT', live: liveFindings.filter((f) => f.findingType === 'STALE_SNAPSHOT').length, simulated: simFindings.filter((f) => f.findingType === 'STALE_SNAPSHOT').length },
        { type: 'INCOMPLETE_COVERAGE', live: liveFindings.filter((f) => f.findingType === 'INCOMPLETE_COVERAGE').length, simulated: simFindings.filter((f) => f.findingType === 'INCOMPLETE_COVERAGE').length },
      ],
    });
  });

  // --- NOTIFICATIONS ---
  router.post('/notifications/:notificationId/acknowledge', requireAuth, (req, res) => {
    const db = getDb();
    const session = (req as Request & { operatorSession?: ActiveSession }).operatorSession!;
    const info = db
      .prepare('UPDATE notifications SET acknowledged = 1, acknowledged_by = ? WHERE id = ?')
      .run(session.actor, req.params.notificationId);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // --- REPRODUCIBLE DEMO RESET ---
  router.post('/demo/reset', requireAuth, requireRole(['SUPERVISOR', 'ADMIN']), (_req, res) => {
    resetDemoDatabase(getDb());
    res.json({ ok: true, message: 'Demo warehouse fixtures reset cleanly to deterministic baseline.' });
  });

  return router;
}
