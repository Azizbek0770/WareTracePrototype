import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  chunkDocumentText,
  LOCAL_EMBEDDING_DIM,
  LOCAL_EMBEDDING_MODEL,
} from '../src/domain/ragChunker.js';

export interface MigrationDef {
  id: string;
  sql: string;
}

export const MIGRATIONS: MigrationDef[] = [
  {
    id: '0001_warehouse_topology',
    sql: `
      CREATE TABLE IF NOT EXISTS warehouses (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        facility_location TEXT NOT NULL,
        width_meters REAL NOT NULL,
        depth_meters REAL NOT NULL,
        dock_x REAL NOT NULL,
        dock_z REAL NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS zones (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        zone_type TEXT NOT NULL CHECK(zone_type IN ('STORAGE','RECEIVING','QUARANTINE','DISPATCH')),
        min_x REAL NOT NULL,
        max_x REAL NOT NULL,
        min_z REAL NOT NULL,
        max_z REAL NOT NULL,
        UNIQUE(warehouse_id, code)
      );

      CREATE TABLE IF NOT EXISTS racks (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        zone_id TEXT NOT NULL REFERENCES zones(id),
        code TEXT NOT NULL,
        aisle TEXT NOT NULL,
        pos_x REAL NOT NULL,
        pos_z REAL NOT NULL,
        width REAL NOT NULL,
        depth REAL NOT NULL,
        levels INTEGER NOT NULL,
        facing TEXT NOT NULL CHECK(facing IN ('NORTH','SOUTH','EAST','WEST')),
        UNIQUE(warehouse_id, code)
      );

      CREATE TABLE IF NOT EXISTS bins (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        zone_id TEXT NOT NULL REFERENCES zones(id),
        rack_id TEXT NOT NULL REFERENCES racks(id),
        code TEXT NOT NULL,
        aisle TEXT NOT NULL,
        level INTEGER NOT NULL,
        bay INTEGER NOT NULL,
        pos_x REAL NOT NULL,
        pos_y REAL NOT NULL,
        pos_z REAL NOT NULL,
        width REAL NOT NULL,
        height REAL NOT NULL,
        depth REAL NOT NULL,
        standoff_x REAL NOT NULL,
        standoff_z REAL NOT NULL,
        capacity_units INTEGER NOT NULL,
        max_weight_kg REAL NOT NULL,
        is_quarantine INTEGER NOT NULL DEFAULT 0,
        UNIQUE(warehouse_id, code)
      );

      CREATE TABLE IF NOT EXISTS skus (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        barcode TEXT NOT NULL UNIQUE,
        length_cm REAL NOT NULL,
        width_cm REAL NOT NULL,
        height_cm REAL NOT NULL,
        weight_kg REAL NOT NULL,
        fragile INTEGER NOT NULL DEFAULT 0,
        unit_value_usd REAL
      );
    `,
  },
  {
    id: '0002_inventory_and_handling_units',
    sql: `
      CREATE TABLE IF NOT EXISTS expected_inventory (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        bin_id TEXT NOT NULL REFERENCES bins(id),
        sku_id TEXT NOT NULL REFERENCES skus(id),
        expected_quantity INTEGER NOT NULL CHECK(expected_quantity >= 0),
        quarantined_quantity INTEGER NOT NULL DEFAULT 0 CHECK(quarantined_quantity >= 0),
        revision INTEGER NOT NULL DEFAULT 1,
        last_counted_at TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(warehouse_id, bin_id, sku_id)
      );

      CREATE TABLE IF NOT EXISTS handling_units (
        id TEXT PRIMARY KEY,
        hu_code TEXT NOT NULL UNIQUE,
        barcode TEXT NOT NULL UNIQUE,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        bin_id TEXT REFERENCES bins(id),
        sku_id TEXT NOT NULL REFERENCES skus(id),
        quantity INTEGER NOT NULL CHECK(quantity >= 0),
        status TEXT NOT NULL CHECK(status IN ('AVAILABLE','QUARANTINED','IN_INSPECTION','HOLD','DISPATCHED')),
        lot_number TEXT NOT NULL,
        received_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS inventory_transactions (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        bin_id TEXT REFERENCES bins(id),
        sku_id TEXT NOT NULL REFERENCES skus(id),
        handling_unit_id TEXT REFERENCES handling_units(id),
        transaction_type TEXT NOT NULL,
        quantity_delta INTEGER NOT NULL,
        previous_revision INTEGER NOT NULL,
        new_revision INTEGER NOT NULL,
        actor TEXT NOT NULL,
        reason TEXT NOT NULL,
        origin TEXT NOT NULL CHECK(origin IN ('LIVE','SIMULATED')),
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: '0003_inspections_and_quarantine',
    sql: `
      CREATE TABLE IF NOT EXISTS inspection_records (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        handling_unit_id TEXT NOT NULL REFERENCES handling_units(id),
        verdict TEXT NOT NULL CHECK(verdict IN ('PASS','FAIL')),
        checklist_json TEXT NOT NULL,
        notes TEXT NOT NULL,
        evidence_ref TEXT,
        inspector TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: '0004_audit_sessions_and_findings',
    sql: `
      CREATE TABLE IF NOT EXISTS audit_sessions (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        mode TEXT NOT NULL CHECK(mode IN ('LIVE','SIMULATED')),
        status TEXT NOT NULL CHECK(status IN ('ACTIVE','COMPARED','CLOSED')),
        scope_bin_ids_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        notes TEXT NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS audit_snapshots (
        id TEXT PRIMARY KEY,
        audit_id TEXT NOT NULL REFERENCES audit_sessions(id),
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        bin_id TEXT NOT NULL REFERENCES bins(id),
        sku_id TEXT NOT NULL REFERENCES skus(id),
        expected_quantity INTEGER NOT NULL,
        inventory_revision INTEGER NOT NULL,
        captured_at TEXT NOT NULL,
        UNIQUE(audit_id, bin_id, sku_id)
      );

      CREATE TABLE IF NOT EXISTS audit_findings (
        id TEXT PRIMARY KEY,
        audit_id TEXT NOT NULL REFERENCES audit_sessions(id),
        rule_id TEXT NOT NULL,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        bin_id TEXT NOT NULL REFERENCES bins(id),
        sku_id TEXT NOT NULL REFERENCES skus(id),
        handling_unit_code TEXT,
        expected_quantity INTEGER NOT NULL,
        observed_quantity INTEGER,
        discrepancy INTEGER,
        finding_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        priority_score INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('OPEN','IN_REVIEW','ESCALATED','RESOLVED','DISMISSED')),
        source TEXT NOT NULL,
        origin TEXT NOT NULL CHECK(origin IN ('LIVE','SIMULATED')),
        observation_event_id TEXT,
        device_id TEXT,
        assigned_to TEXT,
        supporting_tx_ids_json TEXT NOT NULL,
        suggested_steps_json TEXT NOT NULL,
        detected_at TEXT NOT NULL,
        resolved_at TEXT,
        UNIQUE(audit_id, bin_id, sku_id, finding_type)
      );

      CREATE TABLE IF NOT EXISTS finding_reviews (
        id TEXT PRIMARY KEY,
        finding_id TEXT NOT NULL REFERENCES audit_findings(id),
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        notes TEXT NOT NULL,
        previous_state TEXT NOT NULL,
        new_state TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: '0005_robot_missions_and_notifications',
    sql: `
      CREATE TABLE IF NOT EXISTS robot_missions (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        audit_id TEXT REFERENCES audit_sessions(id),
        robot_id TEXT NOT NULL,
        target_bin_id TEXT NOT NULL REFERENCES bins(id),
        state TEXT NOT NULL,
        waypoints_json TEXT NOT NULL,
        travel_distance_meters REAL NOT NULL DEFAULT 0,
        elapsed_seconds REAL NOT NULL DEFAULT 0,
        mast_height_meters REAL NOT NULL DEFAULT 0.55,
        simulated_observation_json TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        dedupe_key TEXT NOT NULL UNIQUE,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0,
        acknowledged_by TEXT,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: '0006_audit_observation_sources',
    sql: `
      CREATE TABLE IF NOT EXISTS stock_observations (
        id TEXT PRIMARY KEY,
        audit_id TEXT NOT NULL REFERENCES audit_sessions(id),
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        event_id TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL CHECK(source IN ('MANUAL_COUNT','HANDHELD_SCANNER','CSV_IMPORT','SIMULATED_AMR')),
        device_id TEXT,
        bin_id TEXT NOT NULL REFERENCES bins(id),
        sku_id TEXT NOT NULL REFERENCES skus(id),
        observed_quantity INTEGER NOT NULL CHECK(observed_quantity >= 0),
        actor TEXT NOT NULL,
        handling_unit_code TEXT,
        observed_at TEXT NOT NULL,
        notes TEXT,
        origin TEXT NOT NULL CHECK(origin IN ('LIVE','SIMULATED'))
      );
    `,
  },
  {
    id: '0007_knowledge_and_optimization',
    sql: `
      CREATE TABLE IF NOT EXISTS kb_documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        filename TEXT NOT NULL,
        category TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        content_hash TEXT NOT NULL UNIQUE,
        raw_content TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('UPLOADED','PROCESSING','INDEXED','FAILED')),
        chunk_count INTEGER NOT NULL DEFAULT 0,
        embedding_model TEXT NOT NULL,
        embedding_dim INTEGER NOT NULL,
        error_message TEXT,
        uploaded_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        indexed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS kb_chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        section_heading TEXT NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL,
        content TEXT NOT NULL,
        embedding_json TEXT NOT NULL,
        embedding_model TEXT NOT NULL,
        embedding_dim INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kb_queries (
        id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        mode TEXT NOT NULL,
        model_used TEXT,
        insufficient_evidence INTEGER NOT NULL DEFAULT 0,
        citation_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS optimization_scenarios (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        scenario_type TEXT NOT NULL CHECK(scenario_type IN ('REPACKAGING','STORAGE','AUDIT_PRIORITY')),
        name TEXT NOT NULL,
        algorithm_note TEXT NOT NULL,
        input_json TEXT NOT NULL,
        result_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('PROPOSED','APPROVED','REJECTED')),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: '0008_system_event_feed',
    sql: `
      CREATE TABLE IF NOT EXISTS system_events (
        id TEXT PRIMARY KEY,
        warehouse_id TEXT REFERENCES warehouses(id),
        category TEXT NOT NULL CHECK(category IN ('AMR_STATUS','BIN_INSPECTION','ROLE_SWITCH','AUDIT_EVENT','OBSERVATION','SAP_BRIDGE','SYSTEM')),
        severity TEXT NOT NULL CHECK(severity IN ('INFO','WARNING','CRITICAL')),
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        entity_ref TEXT,
        origin TEXT NOT NULL CHECK(origin IN ('LIVE','SIMULATED')),
        sap_object TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_system_events_created ON system_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_system_events_wh ON system_events(warehouse_id, created_at DESC);
    `,
  },
];

let dbInstance: Database.Database | null = null;

export function getDbPath(): string {
  const configured = (process.env.WARETRACE_DB_PATH || '').trim();
  if (configured === ':memory:') {
    return configured;
  }
  if (process.env.VERCEL) {
    const tmpRoot = path.resolve(os.tmpdir());
    if (!configured) {
      return path.join(tmpRoot, 'waretrace.sqlite');
    }
    const resolved = path.resolve(process.cwd(), configured);
    if (resolved === tmpRoot || resolved.startsWith(`${tmpRoot}${path.sep}`)) {
      return resolved;
    }
    // Vercel's /var/task bundle directory is read-only; redirect relative/non-tmp paths to /tmp.
    return path.join(tmpRoot, path.basename(resolved) || 'waretrace.sqlite');
  }
  return path.resolve(process.cwd(), configured || './data/waretrace.sqlite');
}

export function initDatabase(customPath?: string): Database.Database {
  if (dbInstance && !customPath) return dbInstance;
  const targetPath = customPath || getDbPath();
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  runMigrations(db);
  seedIfEmpty(db);
  upgradeLegacyDemoIfNeeded(db);

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function runMigrations(db: Database.Database): string[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);
  const appliedRows = db.prepare('SELECT id FROM schema_migrations ORDER BY id').all() as Array<{ id: string }>;
  const applied = new Set(appliedRows.map((r) => r.id));

  for (const mig of MIGRATIONS) {
    if (!applied.has(mig.id)) {
      const tx = db.transaction(() => {
        db.exec(mig.sql);
        db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
          mig.id,
          new Date().toISOString(),
        );
      });
      tx();
      applied.add(mig.id);
    }
  }
  return Array.from(applied).sort();
}

export function getAppliedMigrations(db: Database.Database): string[] {
  const rows = db.prepare('SELECT id FROM schema_migrations ORDER BY id').all() as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

export const SEEDED_SOPS: Array<{ title: string; filename: string; category: string; content: string }> = [
  {
    title: 'SOP-INV-04: Inventory Discrepancy & Shortage Investigation Procedure',
    filename: 'SOP-INV-04-shortage-investigation.md',
    category: 'Inventory Investigation',
    content: `# SOP-INV-04: Inventory Discrepancy & Shortage Investigation Procedure

## 1. Purpose and Control Principle
This procedure governs the investigation of physical-to-system inventory variances detected by handheld cycle counts, CSV reconciliations, or simulated AMR observations.
An observation event is evidence only and NEVER authorizes an automatic rewrite of expected inventory records.

## 2. Immediate Shortage Verification (MISSING Findings)
When a bin exhibits a negative variance (observed quantity less than expected quantity):
1. Verify the bin location barcode and SKU identifier match the audit snapshot before initiating recount.
2. Perform a blind physical recount of the target bin and confirm handling unit (HU) labels are unobstructed.
3. Inspect adjacent bays on the same rack level and directly above/below for mis-putaway stock.
4. Check the Quarantine Cage (QRN) and Receiving Staging (RCV) for units held during quality inspection or unposted returns.

## 3. Ledger & Transaction Reconciliation
Review the last 14 days of inventory transactions for the affected Bin and SKU:
1. Check whether pick confirmations were executed without decrementing expected stock or were double-picked.
2. Verify if the audit snapshot revision is stale relative to the current expected inventory revision.
3. Cross-check shipping manifests and transfer logs for unrecorded inter-bin movements.

## 4. Supervisor Escalation and Resolution
1. Shortages of 2 or more high-value servo/electronic units or >=25% bin variance require Supervisor review.
2. Document all physical verification notes in the append-only Finding Review log.
3. Only a Supervisor or Admin may approve an inventory adjustment proposal after verifying physical and ledger evidence.`,
  },
  {
    title: 'SOP-QRN-02: Receiving Inspection & Quarantine Hold Protocol',
    filename: 'SOP-QRN-02-receiving-quarantine.md',
    category: 'Quality Inspection',
    content: `# SOP-QRN-02: Receiving Inspection & Quarantine Hold Protocol

## 1. Receiving Identification
All inbound pallets and cartons must be scanned or manually decoded at Receiving Staging (RCV-01).
Operators must verify Handling Unit (HU) code, SKU barcode, lot number, and manifest quantity before putaway.

## 2. Quality Checklist Criteria
Inspectors must evaluate four mandatory criteria:
1. Packaging integrity (no crush damage, puncture, or moisture ingress).
2. Barcode and human-readable label legibility.
3. Tamper-evident factory seal verification.
4. Physical quantity alignment with delivery manifest.

## 3. Quarantine Segregation Rules
If ANY mandatory checklist item fails, record a FAIL verdict with defect notes and evidence reference.
Failed handling units must be transferred immediately to Quarantine Cage (QRN-01) and marked QUARANTINED.
Quarantined stock must remain segregated from normal available expected stock and cannot be allocated to picks without formal quality release.`,
  },
  {
    title: 'SOP-AMR-07: Telescopic-Mast AMR Audit Operations & Provenance',
    filename: 'SOP-AMR-07-amr-audit-operations.md',
    category: 'Robotics & AMR',
    content: `# SOP-AMR-07: Telescopic-Mast AMR Audit Operations & Provenance

## 1. Operational Scope and Safety Boundaries
The telescopic-mast Autonomous Mobile Robot (AMR-T01) operates strictly along marked navigation aisles using deterministic grid route planning.
Simulated AMR missions are explicitly tagged SIMULATED and use observation source SIMULATED_AMR.

## 2. Telescopic Mast Observation Sequence
Upon arriving at a target bin standoff coordinate:
1. Halt mobile chassis and align optical scanner face perpendicular to the rack bay.
2. Extend telescopic mast smoothly to the calibrated shelf elevation (0.55m stowed up to 4.20m Level 3).
3. Capture simulated POV optical label and unit count observation.
4. Retract mast fully to stowed height before returning to charging dock.

## 3. Observation Provenance & Human Gate
Every AMR observation must carry unique event_id, device_id, timestamp, persisted bin UUID, persisted SKU UUID, and operator actor.
Operators must explicitly review and submit simulated observations to the Audit API; background auto-submission is strictly prohibited.`,
  },
  {
    title: 'SOP-STG-05: Rack Capacity, Repackaging & Slotting Policy',
    filename: 'SOP-STG-05-storage-repackaging.md',
    category: 'Storage & Optimization',
    content: `# SOP-STG-05: Rack Capacity, Repackaging & Slotting Policy

## 1. Bin Capacity Thresholds
Storage bins exceeding 80% unit capacity create pick congestion and heighten mis-count risk during audits.
Relocation proposals generated by Optimization Laboratory remain advisory until explicitly approved by a Supervisor.

## 2. Fragile Repackaging Constraints
Items flagged as fragile must maintain upright orientation (no 90-degree vertical tilt), include minimum 1.5 cm protective clearance, and never exceed two stacked layers per carton.
Gross carton weight including cardboard tare must never exceed ergonomic handling limits (25 kg standard, 45 kg half-pallet mechanical lift).`,
  },
];

export function seedIfEmpty(db: Database.Database): void {
  const existingWh = db.prepare('SELECT COUNT(*) as cnt FROM warehouses').get() as { cnt: number };
  if (existingWh.cnt > 0) return;

  const now = new Date('2026-11-27T07:30:00Z').toISOString();
  const daysAgo = (d: number) =>
    new Date(Date.parse('2026-11-27T07:30:00Z') - d * 24 * 60 * 60 * 1000).toISOString();

  const tx = db.transaction(() => {
    // 1. Warehouses (RIX-DEMO expanded 3-aisle hub + HEL-HUB Nordic depot)
    const insertWh = db.prepare(`
      INSERT INTO warehouses (id, code, name, facility_location, width_meters, depth_meters, dock_x, dock_z, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertWh.run('wh-rix-demo-0001', 'RIX-DEMO', 'Riga Industrial Fulfillment Hub', 'Riga, Latvia · Terminal 4', 36, 24, -14.5, 9.0, now);
    insertWh.run('wh-hel-hub-0002', 'HEL-HUB', 'Helsinki Nordic Parts Depot', 'Vantaa, Finland · Logistics Park B', 28, 20, -11.0, 7.5, now);

    // 2. Zones for RIX-DEMO (3 Storage Zones + Receiving + Outbound Dispatch + Quarantine)
    const insertZone = db.prepare(`
      INSERT INTO zones (id, warehouse_id, code, name, zone_type, min_x, max_x, min_z, max_z)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertZone.run('zone-rix-stg-a', 'wh-rix-demo-0001', 'Z-STG-A', 'High-Density Storage A (Aisle 1)', 'STORAGE', -13.5, -5.0, -9.5, 2.5);
    insertZone.run('zone-rix-stg-b', 'wh-rix-demo-0001', 'Z-STG-B', 'Bulk Component Storage B (Aisle 2)', 'STORAGE', -3.5, 5.0, -9.5, 2.5);
    insertZone.run('zone-rix-stg-c', 'wh-rix-demo-0001', 'Z-STG-C', 'Precision Robotics & Spares C (Aisle 3)', 'STORAGE', 6.5, 15.0, -9.5, 2.5);
    insertZone.run('zone-rix-rcv', 'wh-rix-demo-0001', 'Z-RCV', 'Inbound Receiving Dock', 'RECEIVING', -16.5, -6.5, 5.5, 10.5);
    insertZone.run('zone-rix-dsp', 'wh-rix-demo-0001', 'Z-DSP', 'Outbound Dispatch Staging', 'DISPATCH', -4.5, 5.5, 5.5, 10.5);
    insertZone.run('zone-rix-qrn', 'wh-rix-demo-0001', 'Z-QRN', 'Quality Quarantine Cage', 'QUARANTINE', 7.5, 16.5, 5.5, 10.5);

    // Zones for HEL-HUB
    insertZone.run('zone-hel-stg-a', 'wh-hel-hub-0002', 'Z-STG-A', 'Nordic Fast-Pick A (Aisle 1)', 'STORAGE', -9.0, 0.0, -7.5, 2.5);
    insertZone.run('zone-hel-stg-b', 'wh-hel-hub-0002', 'Z-STG-B', 'Nordic Reserve B (Aisle 2)', 'STORAGE', 1.5, 10.5, -7.5, 2.5);
    insertZone.run('zone-hel-rcv', 'wh-hel-hub-0002', 'Z-RCV', 'Receiving Bay', 'RECEIVING', -12.5, -5.0, 4.5, 8.5);
    insertZone.run('zone-hel-qrn', 'wh-hel-hub-0002', 'Z-QRN', 'Quarantine Bay', 'QUARANTINE', 5.0, 12.5, 4.5, 8.5);

    // 3. Racks for RIX-DEMO (6 main racks across 3 wide navigable aisles + Receiving, Dispatch, Quarantine)
    const insertRack = db.prepare(`
      INSERT INTO racks (id, warehouse_id, zone_id, code, aisle, pos_x, pos_z, width, depth, levels, facing)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertRack.run('rack-rix-a', 'wh-rix-demo-0001', 'zone-rix-stg-a', 'R-A', 'Aisle 1', -12.0, -3.5, 1.6, 9.6, 3, 'EAST');
    insertRack.run('rack-rix-b', 'wh-rix-demo-0001', 'zone-rix-stg-a', 'R-B', 'Aisle 1', -6.5, -3.5, 1.6, 9.6, 3, 'WEST');
    insertRack.run('rack-rix-c', 'wh-rix-demo-0001', 'zone-rix-stg-b', 'R-C', 'Aisle 2', -2.0, -3.5, 1.6, 9.6, 3, 'EAST');
    insertRack.run('rack-rix-d', 'wh-rix-demo-0001', 'zone-rix-stg-b', 'R-D', 'Aisle 2', 3.5, -3.5, 1.6, 9.6, 3, 'WEST');
    insertRack.run('rack-rix-e', 'wh-rix-demo-0001', 'zone-rix-stg-c', 'R-E', 'Aisle 3', 8.0, -3.5, 1.6, 9.6, 3, 'EAST');
    insertRack.run('rack-rix-f', 'wh-rix-demo-0001', 'zone-rix-stg-c', 'R-F', 'Aisle 3', 13.5, -3.5, 1.6, 9.6, 3, 'WEST');
    insertRack.run('rack-rix-rcv', 'wh-rix-demo-0001', 'zone-rix-rcv', 'R-RCV', 'Receiving Lane', -9.5, 8.2, 2.4, 1.6, 1, 'NORTH');
    insertRack.run('rack-rix-dsp', 'wh-rix-demo-0001', 'zone-rix-dsp', 'R-DSP', 'Dispatch Lane', 0.5, 8.2, 4.4, 1.6, 1, 'NORTH');
    insertRack.run('rack-rix-qrn', 'wh-rix-demo-0001', 'zone-rix-qrn', 'R-QRN', 'Quarantine Lane', 12.0, 8.2, 2.4, 1.6, 1, 'NORTH');

    // Racks for HEL-HUB (2 aisles, 4 storage racks)
    insertRack.run('rack-hel-a', 'wh-hel-hub-0002', 'zone-hel-stg-a', 'H-A', 'Aisle 1', -7.2, -2.5, 1.6, 7.2, 2, 'EAST');
    insertRack.run('rack-hel-b', 'wh-hel-hub-0002', 'zone-hel-stg-a', 'H-B', 'Aisle 1', -1.8, -2.5, 1.6, 7.2, 2, 'WEST');
    insertRack.run('rack-hel-c', 'wh-hel-hub-0002', 'zone-hel-stg-b', 'H-C', 'Aisle 2', 3.2, -2.5, 1.6, 7.2, 2, 'EAST');
    insertRack.run('rack-hel-d', 'wh-hel-hub-0002', 'zone-hel-stg-b', 'H-D', 'Aisle 2', 8.6, -2.5, 1.6, 7.2, 2, 'WEST');
    insertRack.run('rack-hel-rcv', 'wh-hel-hub-0002', 'zone-hel-rcv', 'H-RCV', 'Receiving', -8.0, 6.5, 2.0, 1.4, 1, 'NORTH');
    insertRack.run('rack-hel-qrn', 'wh-hel-hub-0002', 'zone-hel-qrn', 'H-QRN', 'Quarantine', 8.5, 6.5, 2.0, 1.4, 1, 'NORTH');

    // 4. Bins for RIX-DEMO (24 bins across 3 aisles + Receiving, Dispatch, Quarantine)
    const insertBin = db.prepare(`
      INSERT INTO bins (
        id, warehouse_id, zone_id, rack_id, code, aisle, level, bay,
        pos_x, pos_y, pos_z, width, height, depth, standoff_x, standoff_z,
        capacity_units, max_weight_kg, is_quarantine
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const rixBins: Array<[string, string, string, string, string, number, number, number, number, number, number, number, number, number, number]> = [
      // Rack A (facing EAST -> Aisle 1 at x = -9.25)
      ['bin-rix-a01-0001', 'zone-rix-stg-a', 'rack-rix-a', 'A-01', 'Aisle 1', 2, 1, -12.0, 2.05, -6.2, -9.25, -6.2, 12, 400, 0],
      ['bin-rix-a02-0002', 'zone-rix-stg-a', 'rack-rix-a', 'A-02', 'Aisle 1', 1, 1, -12.0, 0.75, -6.2, -9.25, -6.2, 20, 600, 0],
      ['bin-rix-a03-0003', 'zone-rix-stg-a', 'rack-rix-a', 'A-03', 'Aisle 1', 2, 2, -12.0, 2.05, -3.5, -9.25, -3.5, 16, 400, 0],
      ['bin-rix-a04-0004', 'zone-rix-stg-a', 'rack-rix-a', 'A-04', 'Aisle 1', 3, 2, -12.0, 3.35, -3.5, -9.25, -3.5, 12, 300, 0],
      ['bin-rix-a05-0005', 'zone-rix-stg-a', 'rack-rix-a', 'A-05', 'Aisle 1', 1, 3, -12.0, 0.75, -0.8, -9.25, -0.8, 24, 600, 0],

      // Rack B (facing WEST -> Aisle 1 at x = -9.25)
      ['bin-rix-b01-0006', 'zone-rix-stg-a', 'rack-rix-b', 'B-01', 'Aisle 1', 1, 1, -6.5, 0.75, -6.2, -9.25, -6.2, 20, 500, 0],
      ['bin-rix-b02-0007', 'zone-rix-stg-a', 'rack-rix-b', 'B-02', 'Aisle 1', 2, 2, -6.5, 2.05, -3.5, -9.25, -3.5, 15, 400, 0],
      ['bin-rix-b03-0008', 'zone-rix-stg-a', 'rack-rix-b', 'B-03', 'Aisle 1', 3, 3, -6.5, 3.35, -0.8, -9.25, -0.8, 14, 300, 0],

      // Rack C (facing EAST -> Aisle 2 at x = 0.75)
      ['bin-rix-c01-0009', 'zone-rix-stg-b', 'rack-rix-c', 'C-01', 'Aisle 2', 1, 1, -2.0, 0.75, -6.2, 0.75, -6.2, 30, 750, 0],
      ['bin-rix-c02-0010', 'zone-rix-stg-b', 'rack-rix-c', 'C-02', 'Aisle 2', 2, 2, -2.0, 2.05, -3.5, 0.75, -3.5, 18, 450, 0],
      ['bin-rix-c03-0011', 'zone-rix-stg-b', 'rack-rix-c', 'C-03', 'Aisle 2', 3, 3, -2.0, 3.35, -0.8, 0.75, -0.8, 12, 320, 0],

      // Rack D (facing WEST -> Aisle 2 at x = 0.75)
      ['bin-rix-d01-0012', 'zone-rix-stg-b', 'rack-rix-d', 'D-01', 'Aisle 2', 1, 1, 3.5, 0.75, -6.2, 0.75, -6.2, 25, 700, 0],
      ['bin-rix-d02-0013', 'zone-rix-stg-b', 'rack-rix-d', 'D-02', 'Aisle 2', 2, 2, 3.5, 2.05, -3.5, 0.75, -3.5, 20, 500, 0],
      ['bin-rix-d03-0014', 'zone-rix-stg-b', 'rack-rix-d', 'D-03', 'Aisle 2', 1, 3, 3.5, 0.75, -0.8, 0.75, -0.8, 24, 650, 0],

      // Rack E (facing EAST -> Aisle 3 at x = 10.75)
      ['bin-rix-e01-0017', 'zone-rix-stg-c', 'rack-rix-e', 'E-01', 'Aisle 3', 1, 1, 8.0, 0.75, -6.2, 10.75, -6.2, 22, 550, 0],
      ['bin-rix-e02-0018', 'zone-rix-stg-c', 'rack-rix-e', 'E-02', 'Aisle 3', 2, 2, 8.0, 2.05, -3.5, 10.75, -3.5, 16, 420, 0],
      ['bin-rix-e03-0019', 'zone-rix-stg-c', 'rack-rix-e', 'E-03', 'Aisle 3', 3, 3, 8.0, 3.35, -0.8, 10.75, -0.8, 14, 340, 0],

      // Rack F (facing WEST -> Aisle 3 at x = 10.75)
      ['bin-rix-f01-0020', 'zone-rix-stg-c', 'rack-rix-f', 'F-01', 'Aisle 3', 1, 1, 13.5, 0.75, -6.2, 10.75, -6.2, 20, 500, 0],
      ['bin-rix-f02-0021', 'zone-rix-stg-c', 'rack-rix-f', 'F-02', 'Aisle 3', 2, 2, 13.5, 2.05, -3.5, 10.75, -3.5, 16, 400, 0],
      ['bin-rix-f03-0022', 'zone-rix-stg-c', 'rack-rix-f', 'F-03', 'Aisle 3', 3, 3, 13.5, 3.35, -0.8, 10.75, -0.8, 12, 300, 0],

      // Receiving, Outbound Dispatch & Quarantine
      ['bin-rix-rcv-0015', 'zone-rix-rcv', 'rack-rix-rcv', 'RCV-01', 'Receiving Lane', 1, 1, -9.5, 0.65, 8.2, -9.5, 5.2, 40, 1200, 0],
      ['bin-rix-dsp-0023', 'zone-rix-dsp', 'rack-rix-dsp', 'DSP-01', 'Dispatch Lane', 1, 1, -0.6, 0.65, 8.2, -0.6, 5.2, 32, 950, 0],
      ['bin-rix-dsp-0024', 'zone-rix-dsp', 'rack-rix-dsp', 'DSP-02', 'Dispatch Lane', 1, 2, 1.6, 0.65, 8.2, 1.6, 5.2, 32, 950, 0],
      ['bin-rix-qrn-0016', 'zone-rix-qrn', 'rack-rix-qrn', 'QRN-01', 'Quarantine Lane', 1, 1, 12.0, 0.65, 8.2, 12.0, 5.2, 20, 800, 1],
    ];

    for (const b of rixBins) {
      insertBin.run(
        b[0], 'wh-rix-demo-0001', b[1], b[2], b[3], b[4], b[5], b[6],
        b[7], b[8], b[9], 1.5, 1.05, 2.2, b[10], b[11], b[12], b[13], b[14],
      );
    }

    // Bins for HEL-HUB (9 bins across 2 aisles)
    const helBins: Array<[string, string, string, string, string, number, number, number, number, number, number, number, number, number, number]> = [
      ['bin-hel-a01-0101', 'zone-hel-stg-a', 'rack-hel-a', 'H-01', 'Aisle 1', 1, 1, -7.2, 0.75, -4.2, -4.5, -4.2, 20, 500, 0],
      ['bin-hel-a02-0102', 'zone-hel-stg-a', 'rack-hel-a', 'H-02', 'Aisle 1', 2, 2, -7.2, 2.05, -0.8, -4.5, -0.8, 16, 400, 0],
      ['bin-hel-b01-0103', 'zone-hel-stg-a', 'rack-hel-b', 'H-03', 'Aisle 1', 1, 1, -1.8, 0.75, -4.2, -4.5, -4.2, 18, 500, 0],
      ['bin-hel-b02-0106', 'zone-hel-stg-a', 'rack-hel-b', 'H-04', 'Aisle 1', 2, 2, -1.8, 2.05, -0.8, -4.5, -0.8, 16, 420, 0],
      ['bin-hel-c01-0107', 'zone-hel-stg-b', 'rack-hel-c', 'H-05', 'Aisle 2', 1, 1, 3.2, 0.75, -4.2, 5.9, -4.2, 22, 600, 0],
      ['bin-hel-c02-0108', 'zone-hel-stg-b', 'rack-hel-c', 'H-06', 'Aisle 2', 2, 2, 3.2, 2.05, -0.8, 5.9, -0.8, 18, 460, 0],
      ['bin-hel-d01-0109', 'zone-hel-stg-b', 'rack-hel-d', 'H-07', 'Aisle 2', 1, 1, 8.6, 0.75, -2.5, 5.9, -2.5, 20, 540, 0],
      ['bin-hel-rcv-0104', 'zone-hel-rcv', 'rack-hel-rcv', 'H-RCV-01', 'Receiving', 1, 1, -8.0, 0.65, 6.5, -8.0, 3.8, 30, 1000, 0],
      ['bin-hel-qrn-0105', 'zone-hel-qrn', 'rack-hel-qrn', 'H-QRN-01', 'Quarantine', 1, 1, 8.5, 0.65, 6.5, 8.5, 3.8, 15, 600, 1],
    ];
    for (const b of helBins) {
      insertBin.run(
        b[0], 'wh-hel-hub-0002', b[1], b[2], b[3], b[4], b[5], b[6],
        b[7], b[8], b[9], 1.5, 1.05, 2.2, b[10], b[11], b[12], b[13], b[14],
      );
    }

    // 5. SKUs (12 industrial SKUs including required SKU-001)
    const insertSku = db.prepare(`
      INSERT INTO skus (id, code, name, category, barcode, length_cm, width_cm, height_cm, weight_kg, fragile, unit_value_usd)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertSku.run('sku-001-0001', 'SKU-001', 'Industrial Servo Drive 48V', 'Motion Control', '4750100001011', 24, 16, 12, 2.6, 1, 640);
    insertSku.run('sku-002-0002', 'SKU-002', 'Optical Safety Light Curtain', 'Safety Sensors', '4750100002025', 42, 12, 10, 1.8, 1, 490);
    insertSku.run('sku-003-0003', 'SKU-003', 'Planetary Gearbox Ratio 10:1', 'Drivetrain', '4750100003039', 18, 18, 16, 4.9, 0, 380);
    insertSku.run('sku-004-0004', 'SKU-004', 'PLC Ethernet I/O Module', 'Automation', '4750100004043', 15, 11, 8, 0.65, 1, 295);
    insertSku.run('sku-005-0005', 'SKU-005', 'Heavy-Duty Linear Rail 800mm', 'Mechanical', '4750100005057', 82, 9, 7, 3.4, 0, 210);
    insertSku.run('sku-006-0006', 'SKU-006', '24V Switching Power Supply 480W', 'Power', '4750100006061', 20, 14, 12, 1.45, 0, 165);
    insertSku.run('sku-007-0007', 'SKU-007', 'Pneumatic Proportional Valve', 'Fluid Power', '4750100007075', 16, 12, 11, 1.1, 0, null);
    insertSku.run('sku-008-0008', 'SKU-008', 'LiFePO4 Telemetry Battery Pack', 'Energy', '4750100008089', 26, 18, 15, 4.2, 1, 520);
    insertSku.run('sku-009-0009', 'SKU-009', 'Ultrasonic Level Transmitter', 'Instrumentation', '4750100009093', 21, 14, 14, 1.25, 1, 415);
    insertSku.run('sku-010-0010', 'SKU-010', '6-Axis Cobot Wrist Joint Assembly', 'Robotics', '4750100010105', 32, 22, 18, 6.4, 1, 1280);
    insertSku.run('sku-011-0011', 'SKU-011', 'Brushless DC Torque Motor 24V', 'Motion Control', '4750100011119', 22, 16, 16, 3.8, 0, 340);
    insertSku.run('sku-012-0012', 'SKU-012', 'EtherCAT Industrial Bus Coupler', 'Automation', '4750100012123', 14, 10, 9, 0.48, 1, 245);

    // 6. Expected Inventory for RIX-DEMO (Exact requirement: A-01 / SKU-001 = 8 units!)
    const insertInv = db.prepare(`
      INSERT INTO expected_inventory (id, warehouse_id, bin_id, sku_id, expected_quantity, quarantined_quantity, revision, last_counted_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertInv.run('inv-rix-001', 'wh-rix-demo-0001', 'bin-rix-a01-0001', 'sku-001-0001', 8, 0, 3, daysAgo(19), daysAgo(2));
    insertInv.run('inv-rix-002', 'wh-rix-demo-0001', 'bin-rix-a02-0002', 'sku-002-0002', 14, 0, 2, daysAgo(6), daysAgo(1));
    insertInv.run('inv-rix-003', 'wh-rix-demo-0001', 'bin-rix-a03-0003', 'sku-003-0003', 13, 0, 4, daysAgo(24), daysAgo(3));
    insertInv.run('inv-rix-004', 'wh-rix-demo-0001', 'bin-rix-a04-0004', 'sku-004-0004', 10, 0, 1, null, daysAgo(5));
    insertInv.run('inv-rix-005', 'wh-rix-demo-0001', 'bin-rix-a05-0005', 'sku-006-0006', 18, 0, 2, daysAgo(11), daysAgo(4));
    insertInv.run('inv-rix-006', 'wh-rix-demo-0001', 'bin-rix-b01-0006', 'sku-001-0001', 6, 0, 2, daysAgo(8), daysAgo(2));
    insertInv.run('inv-rix-007', 'wh-rix-demo-0001', 'bin-rix-b02-0007', 'sku-005-0005', 12, 0, 3, daysAgo(16), daysAgo(3));
    insertInv.run('inv-rix-008', 'wh-rix-demo-0001', 'bin-rix-b03-0008', 'sku-007-0007', 11, 0, 1, daysAgo(29), daysAgo(7));
    insertInv.run('inv-rix-009', 'wh-rix-demo-0001', 'bin-rix-c01-0009', 'sku-006-0006', 26, 0, 5, daysAgo(4), daysAgo(1));
    insertInv.run('inv-rix-010', 'wh-rix-demo-0001', 'bin-rix-c02-0010', 'sku-008-0008', 9, 0, 2, daysAgo(15), daysAgo(2));
    insertInv.run('inv-rix-011', 'wh-rix-demo-0001', 'bin-rix-c03-0011', 'sku-004-0004', 4, 0, 1, daysAgo(9), daysAgo(4));
    insertInv.run('inv-rix-012', 'wh-rix-demo-0001', 'bin-rix-d01-0012', 'sku-003-0003', 10, 0, 2, daysAgo(5), daysAgo(2));
    insertInv.run('inv-rix-013', 'wh-rix-demo-0001', 'bin-rix-d02-0013', 'sku-002-0002', 5, 0, 1, daysAgo(12), daysAgo(5));
    insertInv.run('inv-rix-014', 'wh-rix-demo-0001', 'bin-rix-d03-0014', 'sku-007-0007', 7, 0, 1, daysAgo(7), daysAgo(3));
    insertInv.run('inv-rix-016', 'wh-rix-demo-0001', 'bin-rix-e01-0017', 'sku-009-0009', 16, 0, 2, daysAgo(10), daysAgo(2));
    insertInv.run('inv-rix-017', 'wh-rix-demo-0001', 'bin-rix-e02-0018', 'sku-010-0010', 6, 0, 3, daysAgo(18), daysAgo(1));
    insertInv.run('inv-rix-018', 'wh-rix-demo-0001', 'bin-rix-e03-0019', 'sku-012-0012', 11, 0, 1, null, daysAgo(6));
    insertInv.run('inv-rix-019', 'wh-rix-demo-0001', 'bin-rix-f01-0020', 'sku-011-0011', 15, 0, 2, daysAgo(3), daysAgo(1));
    insertInv.run('inv-rix-020', 'wh-rix-demo-0001', 'bin-rix-f02-0021', 'sku-010-0010', 4, 0, 2, daysAgo(14), daysAgo(3));
    insertInv.run('inv-rix-021', 'wh-rix-demo-0001', 'bin-rix-f03-0022', 'sku-009-0009', 9, 0, 1, daysAgo(22), daysAgo(5));
    insertInv.run('inv-rix-022', 'wh-rix-demo-0001', 'bin-rix-dsp-0023', 'sku-011-0011', 8, 0, 1, daysAgo(1), daysAgo(0));
    insertInv.run('inv-rix-023', 'wh-rix-demo-0001', 'bin-rix-dsp-0024', 'sku-012-0012', 14, 0, 1, daysAgo(1), daysAgo(0));
    // Quarantine bin holds quarantined qty separately from normal expected stock
    insertInv.run('inv-rix-015', 'wh-rix-demo-0001', 'bin-rix-qrn-0016', 'sku-008-0008', 0, 3, 2, daysAgo(1), daysAgo(1));

    // Expected Inventory for HEL-HUB
    insertInv.run('inv-hel-001', 'wh-hel-hub-0002', 'bin-hel-a01-0101', 'sku-001-0001', 12, 0, 2, daysAgo(10), daysAgo(2));
    insertInv.run('inv-hel-002', 'wh-hel-hub-0002', 'bin-hel-a02-0102', 'sku-004-0004', 15, 0, 1, daysAgo(21), daysAgo(4));
    insertInv.run('inv-hel-003', 'wh-hel-hub-0002', 'bin-hel-b01-0103', 'sku-006-0006', 9, 0, 2, daysAgo(5), daysAgo(1));
    insertInv.run('inv-hel-004', 'wh-hel-hub-0002', 'bin-hel-b02-0106', 'sku-009-0009', 11, 0, 1, daysAgo(9), daysAgo(2));
    insertInv.run('inv-hel-005', 'wh-hel-hub-0002', 'bin-hel-c01-0107', 'sku-010-0010', 5, 0, 2, daysAgo(12), daysAgo(3));
    insertInv.run('inv-hel-006', 'wh-hel-hub-0002', 'bin-hel-c02-0108', 'sku-011-0011', 14, 0, 1, daysAgo(6), daysAgo(1));
    insertInv.run('inv-hel-007', 'wh-hel-hub-0002', 'bin-hel-d01-0109', 'sku-012-0012', 18, 0, 2, daysAgo(4), daysAgo(1));

    // 7. Handling Units
    const insertHu = db.prepare(`
      INSERT INTO handling_units (id, hu_code, barcode, warehouse_id, bin_id, sku_id, quantity, status, lot_number, received_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertHu.run('hu-rix-1001', 'HU-RIX-1001', 'QR-HU-RIX-1001', 'wh-rix-demo-0001', 'bin-rix-a01-0001', 'sku-001-0001', 8, 'AVAILABLE', 'LOT-26-48V-A', daysAgo(14), daysAgo(2));
    insertHu.run('hu-rix-1002', 'HU-RIX-1002', 'QR-HU-RIX-1002', 'wh-rix-demo-0001', 'bin-rix-a02-0002', 'sku-002-0002', 14, 'AVAILABLE', 'LOT-26-OPT-B', daysAgo(12), daysAgo(1));
    insertHu.run('hu-rix-1003', 'HU-RIX-1003', 'QR-HU-RIX-1003', 'wh-rix-demo-0001', 'bin-rix-a03-0003', 'sku-003-0003', 13, 'AVAILABLE', 'LOT-26-GBX-C', daysAgo(10), daysAgo(3));
    insertHu.run('hu-rix-1004', 'HU-RIX-1004', 'QR-HU-RIX-1004', 'wh-rix-demo-0001', 'bin-rix-rcv-0015', 'sku-004-0004', 12, 'IN_INSPECTION', 'LOT-26-PLC-D', daysAgo(1), now);
    insertHu.run('hu-rix-1005', 'HU-RIX-1005', 'QR-HU-RIX-1005', 'wh-rix-demo-0001', 'bin-rix-rcv-0015', 'sku-001-0001', 6, 'IN_INSPECTION', 'LOT-26-48V-E', daysAgo(0), now);
    insertHu.run('hu-rix-1006', 'HU-RIX-1006', 'QR-HU-RIX-1006', 'wh-rix-demo-0001', 'bin-rix-c01-0009', 'sku-006-0006', 26, 'AVAILABLE', 'LOT-26-PSU-F', daysAgo(9), daysAgo(1));
    insertHu.run('hu-rix-1007', 'HU-RIX-1007', 'QR-HU-RIX-1007', 'wh-rix-demo-0001', 'bin-rix-qrn-0016', 'sku-008-0008', 3, 'QUARANTINED', 'LOT-26-BAT-Q', daysAgo(2), daysAgo(1));
    insertHu.run('hu-rix-1008', 'HU-RIX-1008', 'QR-HU-RIX-1008', 'wh-rix-demo-0001', 'bin-rix-e02-0018', 'sku-010-0010', 6, 'AVAILABLE', 'LOT-26-CBT-G', daysAgo(7), daysAgo(1));
    insertHu.run('hu-rix-1009', 'HU-RIX-1009', 'QR-HU-RIX-1009', 'wh-rix-demo-0001', 'bin-rix-f01-0020', 'sku-011-0011', 15, 'AVAILABLE', 'LOT-26-BLD-H', daysAgo(5), daysAgo(1));
    insertHu.run('hu-rix-1010', 'HU-RIX-1010', 'QR-HU-RIX-1010', 'wh-rix-demo-0001', 'bin-rix-dsp-0023', 'sku-011-0011', 8, 'AVAILABLE', 'LOT-26-DSP-J', daysAgo(1), now);
    insertHu.run('hu-rix-1011', 'HU-RIX-1011', 'QR-HU-RIX-1011', 'wh-rix-demo-0001', 'bin-rix-rcv-0015', 'sku-010-0010', 4, 'IN_INSPECTION', 'LOT-26-CBT-K', daysAgo(0), now);
    insertHu.run('hu-hel-2001', 'HU-HEL-2001', 'QR-HU-HEL-2001', 'wh-hel-hub-0002', 'bin-hel-a01-0101', 'sku-001-0001', 12, 'AVAILABLE', 'LOT-26-HEL-1', daysAgo(8), daysAgo(2));
    insertHu.run('hu-hel-2002', 'HU-HEL-2002', 'QR-HU-HEL-2002', 'wh-hel-hub-0002', 'bin-hel-c01-0107', 'sku-010-0010', 5, 'AVAILABLE', 'LOT-26-HEL-2', daysAgo(4), daysAgo(1));

    // 8. Inventory Transactions
    const insertTx = db.prepare(`
      INSERT INTO inventory_transactions (
        id, warehouse_id, bin_id, sku_id, handling_unit_id, transaction_type,
        quantity_delta, previous_revision, new_revision, actor, reason, origin, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertTx.run('tx-rix-001', 'wh-rix-demo-0001', 'bin-rix-a01-0001', 'sku-001-0001', 'hu-rix-1001', 'PUTAWAY', 10, 1, 2, 'Janis Berzins', 'Putaway from inbound shipment SHP-4418 (SAP EWM WT-400182)', 'LIVE', daysAgo(14));
    insertTx.run('tx-rix-002', 'wh-rix-demo-0001', 'bin-rix-a01-0001', 'sku-001-0001', 'hu-rix-1001', 'PICK', -2, 2, 3, 'Marcus Chen', 'Order pick ORD-88214 (2x Servo Drive 48V · SAP Outbound OBD-99104)', 'LIVE', daysAgo(2));
    insertTx.run('tx-rix-003', 'wh-rix-demo-0001', 'bin-rix-qrn-0016', 'sku-008-0008', 'hu-rix-1007', 'QUARANTINE_MOVE', 3, 1, 2, 'Elena Rostova', 'Failed seal integrity check on inbound battery pack lot (SAP QM-200041)', 'LIVE', daysAgo(1));
    insertTx.run('tx-rix-004', 'wh-rix-demo-0001', 'bin-rix-c01-0009', 'sku-006-0006', 'hu-rix-1006', 'PUTAWAY', 26, 4, 5, 'Janis Berzins', 'Replenishment putaway into C-01', 'LIVE', daysAgo(1));
    insertTx.run('tx-rix-005', 'wh-rix-demo-0001', 'bin-rix-rcv-0015', 'sku-004-0004', 'hu-rix-1004', 'RECEIPT', 12, 0, 1, 'Marcus Chen', 'Inbound dock scan manifest MNF-9021 (ASN-88412)', 'LIVE', daysAgo(1));
    insertTx.run('tx-rix-006', 'wh-rix-demo-0001', 'bin-rix-e02-0018', 'sku-010-0010', 'hu-rix-1008', 'PUTAWAY', 6, 2, 3, 'Janis Berzins', 'High-value cobot joint stowage in Aisle 3 secure bay E-02', 'LIVE', daysAgo(1));
    insertTx.run('tx-rix-007', 'wh-rix-demo-0001', 'bin-rix-dsp-0023', 'sku-011-0011', 'hu-rix-1010', 'TRANSFER', 8, 0, 1, 'Marcus Chen', 'Staged outbound wave W-1127 for Nordic carrier pickup', 'LIVE', now);

    // 9. Historical Inspection Records
    const insertInsp = db.prepare(`
      INSERT INTO inspection_records (id, warehouse_id, handling_unit_id, verdict, checklist_json, notes, evidence_ref, inspector, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertInsp.run(
      'insp-rix-001',
      'wh-rix-demo-0001',
      'hu-rix-1007',
      'FAIL',
      JSON.stringify({
        packagingIntact: false,
        labelLegible: true,
        sealVerified: false,
        quantityMatchesManifest: true,
      }),
      'Outer carton crushed on bottom-left corner; tamper seal broken on 1 of 3 battery packs. Segregated to QRN-01.',
      'EVD-QRN-2026-1126-A',
      'Elena Rostova',
      daysAgo(1),
    );
    insertInsp.run(
      'insp-rix-002',
      'wh-rix-demo-0001',
      'hu-rix-1002',
      'PASS',
      JSON.stringify({
        packagingIntact: true,
        labelLegible: true,
        sealVerified: true,
        quantityMatchesManifest: true,
      }),
      'All 14 safety light curtains verified intact against ASN-7712.',
      'EVD-RCV-2026-1124-B',
      'Marcus Chen',
      daysAgo(3),
    );
    insertInsp.run(
      'insp-rix-003',
      'wh-rix-demo-0001',
      'hu-rix-1008',
      'PASS',
      JSON.stringify({
        packagingIntact: true,
        labelLegible: true,
        sealVerified: true,
        quantityMatchesManifest: true,
      }),
      '6-Axis Cobot wrist joints shock-sensor seals verified green; cleared for Aisle 3 E-02.',
      'EVD-RCV-2026-1126-C',
      'Elena Rostova',
      daysAgo(1),
    );

    // 10. Historical LIVE baseline audit + completed Aisle 3 patrol check
    db.prepare(`
      INSERT INTO audit_sessions (id, code, warehouse_id, mode, status, scope_bin_ids_json, created_by, notes, started_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'aud-rix-live-0001',
      'AUD-LIVE-2026-014',
      'wh-rix-demo-0001',
      'LIVE',
      'CLOSED',
      JSON.stringify(['bin-rix-a02-0002', 'bin-rix-c01-0009', 'bin-rix-f01-0020']),
      'Elena Rostova',
      'Scheduled weekly cycle count across Aisle 1, Aisle 2, and Aisle 3 fast-movers.',
      daysAgo(4),
      daysAgo(4),
    );

    db.prepare(`
      INSERT INTO audit_snapshots (id, audit_id, warehouse_id, bin_id, sku_id, expected_quantity, inventory_revision, captured_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('snap-live-1', 'aud-rix-live-0001', 'wh-rix-demo-0001', 'bin-rix-a02-0002', 'sku-002-0002', 14, 2, daysAgo(4));
    db.prepare(`
      INSERT INTO audit_snapshots (id, audit_id, warehouse_id, bin_id, sku_id, expected_quantity, inventory_revision, captured_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('snap-live-2', 'aud-rix-live-0001', 'wh-rix-demo-0001', 'bin-rix-c01-0009', 'sku-006-0006', 26, 5, daysAgo(4));
    db.prepare(`
      INSERT INTO audit_snapshots (id, audit_id, warehouse_id, bin_id, sku_id, expected_quantity, inventory_revision, captured_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('snap-live-3', 'aud-rix-live-0001', 'wh-rix-demo-0001', 'bin-rix-f01-0020', 'sku-011-0011', 15, 2, daysAgo(4));

    db.prepare(`
      INSERT INTO stock_observations (id, audit_id, warehouse_id, event_id, source, device_id, bin_id, sku_id, observed_quantity, actor, handling_unit_code, observed_at, notes, origin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('obs-live-1', 'aud-rix-live-0001', 'wh-rix-demo-0001', 'evt-hh-2026-014-1', 'HANDHELD_SCANNER', 'HH-RIX-02', 'bin-rix-a02-0002', 'sku-002-0002', 14, 'Marcus Chen', 'HU-RIX-1002', daysAgo(4), 'Matched baseline', 'LIVE');
    db.prepare(`
      INSERT INTO stock_observations (id, audit_id, warehouse_id, event_id, source, device_id, bin_id, sku_id, observed_quantity, actor, handling_unit_code, observed_at, notes, origin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('obs-live-2', 'aud-rix-live-0001', 'wh-rix-demo-0001', 'evt-hh-2026-014-2', 'HANDHELD_SCANNER', 'HH-RIX-02', 'bin-rix-c01-0009', 'sku-006-0006', 26, 'Marcus Chen', 'HU-RIX-1006', daysAgo(4), 'Matched baseline', 'LIVE');
    db.prepare(`
      INSERT INTO stock_observations (id, audit_id, warehouse_id, event_id, source, device_id, bin_id, sku_id, observed_quantity, actor, handling_unit_code, observed_at, notes, origin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('obs-live-3', 'aud-rix-live-0001', 'wh-rix-demo-0001', 'evt-hh-2026-014-3', 'HANDHELD_SCANNER', 'HH-RIX-03', 'bin-rix-f01-0020', 'sku-011-0011', 15, 'Janis Berzins', 'HU-RIX-1009', daysAgo(4), 'Matched baseline', 'LIVE');

    // 11. Initial Notifications
    const insertNotif = db.prepare(`
      INSERT INTO notifications (id, warehouse_id, dedupe_key, severity, title, message, entity_type, entity_id, acknowledged, acknowledged_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)
    `);
    insertNotif.run(
      'notif-qrn-001',
      'wh-rix-demo-0001',
      'quarantine:hu-rix-1007',
      'HIGH',
      'Quarantine Hold Active — HU-RIX-1007',
      '3 units of SKU-008 segregated in QRN-01 following failed seal inspection. Excluded from available stock.',
      'INSPECTION',
      'insp-rix-001',
      daysAgo(1),
    );
    insertNotif.run(
      'notif-age-002',
      'wh-rix-demo-0001',
      'cycle-age:bin-rix-a01-0001',
      'MEDIUM',
      'Cycle Count Due — Bin A-01 (SKU-001)',
      'High-value servo drive position in Aisle 1 last verified 19 days ago. Recommended for AMR-T01 audit.',
      'FINDING',
      'bin-rix-a01-0001',
      now,
    );

    // 11b. Seed Live Audit & System Event Stream (AMR status, bin inspections, role switches, SAP EWM checkpoints)
    const minsAgo = (m: number) => new Date(Date.parse('2026-11-27T07:30:00Z') - m * 60 * 1000).toISOString();
    const insertSysEvt = db.prepare(`
      INSERT INTO system_events (
        id, warehouse_id, category, severity, title, detail, actor, actor_role, entity_ref, origin, sap_object, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertSysEvt.run(
      'evt-seed-001', 'wh-rix-demo-0001', 'SAP_BRIDGE', 'INFO',
      'SAP EWM Stock Baseline Synced (LAGP / LQUA)',
      'Synchronized 24 storage bin coordinates and 23 expected stock positions for RIX-DEMO without variance override.',
      'SAP OData Connector', 'ADMIN', 'RIX-DEMO', 'LIVE', 'API_WAREHOUSE_STOCK_2', minsAgo(42),
    );
    insertSysEvt.run(
      'evt-seed-002', 'wh-rix-demo-0001', 'BIN_INSPECTION', 'CRITICAL',
      'Quarantine Inspection FAIL — QRN-01 (HU-RIX-1007)',
      'Broken tamper seal on SKU-008 battery pack lot; segregated 3 units to QRN-01 cage and blocked pick allocation.',
      'Elena Rostova', 'SUPERVISOR', 'HU-RIX-1007', 'LIVE', 'QM01 / QALS', minsAgo(35),
    );
    insertSysEvt.run(
      'evt-seed-003', 'wh-rix-demo-0001', 'AMR_STATUS', 'INFO',
      'AMR-T01 Dock Calibration Completed (IDLE)',
      'Telescopic mast homed at 0.55m; 3-aisle A* occupancy grid verified clear across Aisles 1–3.',
      'AMR-T01', 'OPERATOR', 'AMR-T01', 'SIMULATED', 'EWM MFS Telegram', minsAgo(26),
    );
    insertSysEvt.run(
      'evt-seed-004', 'wh-rix-demo-0001', 'BIN_INSPECTION', 'INFO',
      'Inbound QA PASS — E-02 (HU-RIX-1008)',
      '6x 6-Axis Cobot Wrist Joint Assemblies passed shock-sensor check and stowed into Aisle 3 bay E-02.',
      'Elena Rostova', 'SUPERVISOR', 'E-02', 'LIVE', 'API_WAREHOUSE_ORDER_TASK', minsAgo(18),
    );
    insertSysEvt.run(
      'evt-seed-005', 'wh-rix-demo-0001', 'AUDIT_EVENT', 'INFO',
      'Weekly LIVE Cycle Count Closed (AUD-LIVE-2026-014)',
      'Reconciled 3/3 fast-mover positions across A-02, C-01, and F-01 with 100% count match.',
      'Elena Rostova', 'SUPERVISOR', 'AUD-LIVE-2026-014', 'LIVE', 'API_PHYSICAL_INVENTORY_DOC', minsAgo(11),
    );
    insertSysEvt.run(
      'evt-seed-006', 'wh-rix-demo-0001', 'ROLE_SWITCH', 'INFO',
      'Shift Supervisor Session Authenticated',
      'Elena Rostova signed in as SUPERVISOR for Riga Terminal 4 shift handover.',
      'Elena Rostova', 'SUPERVISOR', 'SUPERVISOR', 'LIVE', 'SU01 / Role Gate', minsAgo(5),
    );
    insertSysEvt.run(
      'evt-seed-007', 'wh-hel-hub-0002', 'SAP_BRIDGE', 'INFO',
      'HEL-HUB 2-Aisle Topology Verified',
      'Loaded 9 bins and 7 active stock positions for Helsinki Nordic Parts Depot.',
      'SAP OData Connector', 'ADMIN', 'HEL-HUB', 'LIVE', 'API_WAREHOUSE_STOCK_2', minsAgo(20),
    );

    // 12. Seed and index Knowledge Base SOP documents through the real chunking & embedding pipeline
    const insertDoc = db.prepare(`
      INSERT INTO kb_documents (
        id, title, filename, category, mime_type, size_bytes, content_hash, raw_content,
        status, chunk_count, embedding_model, embedding_dim, error_message, uploaded_by, created_at, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    `);
    const insertChunk = db.prepare(`
      INSERT INTO kb_chunks (
        id, document_id, chunk_index, section_heading, line_start, line_end,
        content, embedding_json, embedding_model, embedding_dim
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    SEEDED_SOPS.forEach((sop, idx) => {
      const docId = `kb-doc-seed-00${idx + 1}`;
      const hash = crypto.createHash('sha256').update(sop.content).digest('hex');
      const chunks = chunkDocumentText(sop.content);
      insertDoc.run(
        docId,
        sop.title,
        sop.filename,
        sop.category,
        'text/markdown',
        Buffer.byteLength(sop.content, 'utf8'),
        hash,
        sop.content,
        'INDEXED',
        chunks.length,
        LOCAL_EMBEDDING_MODEL,
        LOCAL_EMBEDDING_DIM,
        'Elena Rostova',
        daysAgo(10 - idx),
        daysAgo(10 - idx),
      );
      for (const ch of chunks) {
        insertChunk.run(
          `${docId}-chk-${ch.chunkIndex}`,
          docId,
          ch.chunkIndex,
          ch.sectionHeading,
          ch.lineStart,
          ch.lineEnd,
          ch.content,
          JSON.stringify(ch.embedding),
          LOCAL_EMBEDDING_MODEL,
          LOCAL_EMBEDDING_DIM,
        );
      }
    });
  });

  tx();
}

export function upgradeLegacyDemoIfNeeded(db: Database.Database): void {
  const rix = db
    .prepare("SELECT width_meters FROM warehouses WHERE id = 'wh-rix-demo-0001'")
    .get() as { width_meters: number } | undefined;
  if (rix && rix.width_meters < 36) {
    resetDemoDatabase(db);
  }
}

export function resetDemoDatabase(db: Database.Database): void {
  const tx = db.transaction(() => {
    db.exec(`
      DELETE FROM system_events;
      DELETE FROM finding_reviews;
      DELETE FROM audit_findings;
      DELETE FROM stock_observations;
      DELETE FROM audit_snapshots;
      DELETE FROM robot_missions;
      DELETE FROM audit_sessions;
      DELETE FROM inspection_records;
      DELETE FROM inventory_transactions;
      DELETE FROM handling_units;
      DELETE FROM expected_inventory;
      DELETE FROM notifications;
      DELETE FROM optimization_scenarios;
      DELETE FROM kb_chunks;
      DELETE FROM kb_documents;
      DELETE FROM kb_queries;
      DELETE FROM bins;
      DELETE FROM racks;
      DELETE FROM zones;
      DELETE FROM skus;
      DELETE FROM warehouses;
    `);
  });
  tx();
  seedIfEmpty(db);
}
