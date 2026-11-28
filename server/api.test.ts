import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import type { Server } from 'node:http';

// Configure isolated temporary SQLite database BEFORE importing server modules
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waretrace-api-test-'));
const dbFile = path.join(tmpDir, 'test.sqlite');
process.env.WARETRACE_DB_PATH = dbFile;

let server: Server;
let baseUrl: string;
let supervisorToken: string;
let operatorToken: string;

async function apiJson<T>(
  route: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe('WARETRACE Backend API & SQLite Persistence Integration', () => {
  before(async () => {
    const { createApiRouter } = await import('./api.js');
    const app = express();
    app.use(express.json({ limit: '4mb' }));
    app.use('/api/v1', createApiRouter());

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        }
        resolve();
      });
    });

    const supSession = await apiJson<{ token: string }>('/auth/session', {
      method: 'POST',
      body: { actor: 'Elena Rostova', role: 'SUPERVISOR' },
    });
    supervisorToken = supSession.data.token;

    const opSession = await apiJson<{ token: string }>('/auth/session', {
      method: 'POST',
      body: { actor: 'Marcus Chen', role: 'OPERATOR' },
    });
    operatorToken = opSession.data.token;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const { closeDb } = await import('./db.js');
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('applies forward-only migrations 0001..0007 and seeds RIX-DEMO + HEL-HUB', async () => {
    const status = await apiJson<{ migrationsApplied: string[]; database: string }>('/system/status');
    assert.equal(status.status, 200);
    assert.equal(status.data.database, 'SQLITE_CONNECTED');
    assert.ok(status.data.migrationsApplied.includes('0006_audit_observation_sources'));
    assert.ok(status.data.migrationsApplied.includes('0007_knowledge_and_optimization'));

    const warehouses = await apiJson<Array<{ id: string; code: string }>>('/warehouses');
    assert.equal(warehouses.status, 200);
    assert.equal(warehouses.data.length, 2);
    assert.ok(warehouses.data.some((w) => w.code === 'RIX-DEMO'));
    assert.ok(warehouses.data.some((w) => w.code === 'HEL-HUB'));
  });

  it('executes full Signature Scenario (A-01 SKU-001 expected 8 -> AMR observed 6 -> MISSING -2 -> expected stays 8 -> SOP citations -> RBAC)', async () => {
    const warehouses = await apiJson<Array<{ id: string; code: string }>>('/warehouses');
    const rix = warehouses.data.find((w) => w.code === 'RIX-DEMO')!;

    const bundleBefore = await apiJson<{
      bins: Array<{ id: string; code: string }>;
      skus: Array<{ id: string; code: string }>;
      inventory: Array<{ binCode: string; skuCode: string; expectedQuantity: number }>;
    }>(`/warehouses/${rix.id}/bundle`);
    const binA01 = bundleBefore.data.bins.find((b) => b.code === 'A-01')!;
    const sku001 = bundleBefore.data.skus.find((s) => s.code === 'SKU-001')!;
    const invBefore = bundleBefore.data.inventory.find((i) => i.binCode === 'A-01' && i.skuCode === 'SKU-001')!;
    assert.equal(invBefore.expectedQuantity, 8);

    // 1. Create SIMULATED audit scoped to A-01
    const auditRes = await apiJson<{ id: string; mode: string; snapshotCount: number }>('/audits', {
      method: 'POST',
      token: supervisorToken,
      body: {
        warehouseId: rix.id,
        mode: 'SIMULATED',
        scopeBinIds: [binA01.id],
        notes: 'Signature A-01 AMR verification',
      },
    });
    assert.equal(auditRes.status, 201);
    assert.equal(auditRes.data.mode, 'SIMULATED');

    // 2. Plan A* mission to A-01
    const missionRes = await apiJson<{ id: string; waypoints: unknown[]; travelDistanceMeters: number }>(
      '/missions',
      {
        method: 'POST',
        token: supervisorToken,
        body: {
          warehouseId: rix.id,
          auditId: auditRes.data.id,
          targetBinId: binA01.id,
          robotId: 'AMR-T01',
        },
      },
    );
    assert.equal(missionRes.status, 201);
    assert.ok(missionRes.data.waypoints.length >= 2);
    assert.ok(missionRes.data.travelDistanceMeters > 0);

    // 3. Submit SIMULATED_AMR observation (qty 6)
    const eventId = 'evt-test-signature-a01-001';
    const obsRes = await apiJson<{ expectedInventoryMutated: boolean; observedQuantity: number }>(
      `/audits/${auditRes.data.id}/observations/events`,
      {
        method: 'POST',
        token: operatorToken,
        body: {
          source: 'SIMULATED_AMR',
          event_id: eventId,
          device_id: 'AMR-T01',
          bin_id: binA01.id,
          sku_id: sku001.id,
          observed_quantity: 6,
          notes: 'Simulated AMR scan at A-01',
        },
      },
    );
    assert.equal(obsRes.status, 201);
    assert.equal(obsRes.data.expectedInventoryMutated, false);
    assert.equal(obsRes.data.observedQuantity, 6);

    // 4. Reject duplicate event_id with HTTP 409
    const dupRes = await apiJson<{ error: string }>(`/audits/${auditRes.data.id}/observations/events`, {
      method: 'POST',
      token: operatorToken,
      body: {
        source: 'SIMULATED_AMR',
        event_id: eventId,
        device_id: 'AMR-T01',
        bin_id: binA01.id,
        sku_id: sku001.id,
        observed_quantity: 6,
      },
    });
    assert.equal(dupRes.status, 409);

    // 5. Run deterministic reconciliation twice (idempotency check)
    const cmp1 = await apiJson<{
      shortageCount: number;
      expectedInventoryMutated: boolean;
      findings: Array<{ id: string; findingType: string; discrepancy: number; expectedQuantity: number; observedQuantity: number }>;
    }>(`/audits/${auditRes.data.id}/compare`, { method: 'POST', token: supervisorToken });
    assert.equal(cmp1.status, 200);
    assert.equal(cmp1.data.expectedInventoryMutated, false);
    assert.equal(cmp1.data.shortageCount, 1);
    const missingFinding = cmp1.data.findings.find((f) => f.findingType === 'MISSING')!;
    assert.equal(missingFinding.discrepancy, -2);
    assert.equal(missingFinding.expectedQuantity, 8);
    assert.equal(missingFinding.observedQuantity, 6);

    const cmp2 = await apiJson<{ findings: Array<{ id: string }> }>(`/audits/${auditRes.data.id}/compare`, {
      method: 'POST',
      token: supervisorToken,
    });
    assert.equal(cmp2.status, 200);
    assert.equal(cmp2.data.findings.length, cmp1.data.findings.length);

    // 6. Verify expected inventory at A-01 is STILL 8
    const bundleAfter = await apiJson<{
      inventory: Array<{ binCode: string; skuCode: string; expectedQuantity: number }>;
    }>(`/warehouses/${rix.id}/bundle`);
    const invAfter = bundleAfter.data.inventory.find((i) => i.binCode === 'A-01' && i.skuCode === 'SKU-001')!;
    assert.equal(invAfter.expectedQuantity, 8);

    // 7. Retrieve grounded SOP explanation for the finding
    const explainRes = await apiJson<{
      insufficientEvidence: boolean;
      citations: Array<{ documentTitle: string; lineStart: number; excerpt: string }>;
      humanDecisionNote: string;
    }>('/knowledge/explain-finding', {
      method: 'POST',
      token: supervisorToken,
      body: { findingId: missingFinding.id, warehouseId: rix.id },
    });
    assert.equal(explainRes.status, 200);
    assert.equal(explainRes.data.insufficientEvidence, false);
    assert.ok(explainRes.data.citations.length >= 1);
    assert.ok(explainRes.data.humanDecisionNote.length > 10);

    // 8. RBAC check: OPERATOR cannot resolve finding (403)
    const opResolveRes = await apiJson<{ error: string }>(`/findings/${missingFinding.id}/reviews`, {
      method: 'POST',
      token: operatorToken,
      body: {
        action: 'MARK_RESOLVED',
        notes: 'Operator attempting unauthorized close',
      },
    });
    assert.equal(opResolveRes.status, 403);

    // 9. SUPERVISOR review succeeds and appends history while preserving expected stock = 8
    const supReviewRes = await apiJson<{ newState: string; expectedInventoryMutated: boolean }>(
      `/findings/${missingFinding.id}/reviews`,
      {
        method: 'POST',
        token: supervisorToken,
        body: {
          action: 'ACKNOWLEDGE',
          notes: 'Supervisor verified AMR evidence and scheduled physical bin recount.',
        },
      },
    );
    assert.equal(supReviewRes.status, 201);
    assert.equal(supReviewRes.data.newState, 'IN_REVIEW');
    assert.equal(supReviewRes.data.expectedInventoryMutated, false);
  });

  it('segregates failed inspections into quarantine and rejects invalid packaging inputs', async () => {
    const warehouses = await apiJson<Array<{ id: string; code: string }>>('/warehouses');
    const rix = warehouses.data.find((w) => w.code === 'RIX-DEMO')!;
    const bundle = await apiJson<{
      handlingUnits: Array<{ id: string; status: string }>;
    }>(`/warehouses/${rix.id}/bundle`);
    const hu = bundle.data.handlingUnits.find((h) => h.status === 'IN_INSPECTION')!;

    const failRes = await apiJson<{ verdict: string; targetBinCode: string }>(
      `/warehouses/${rix.id}/inspections`,
      {
        method: 'POST',
        token: operatorToken,
        body: {
          handlingUnitId: hu.id,
          verdict: 'FAIL',
          checklist: {
            packagingIntact: false,
            labelLegible: true,
            sealVerified: false,
            quantityMatchesManifest: true,
          },
          notes: 'Crushed outer carton corner during inbound transit.',
        },
      },
    );
    assert.equal(failRes.status, 201);
    assert.equal(failRes.data.verdict, 'FAIL');
    assert.equal(failRes.data.targetBinCode, 'QRN-01');

    // Invalid packaging dimensions -> HTTP 400
    const badPack = await apiJson<{ error: string }>('/optimization/repackaging', {
      method: 'POST',
      token: operatorToken,
      body: {
        warehouseId: rix.id,
        name: 'Invalid Zero Dimension Test',
        itemLengthCm: 0,
        itemWidthCm: 10,
        itemHeightCm: 10,
        itemWeightKg: 2,
        quantity: 5,
        fragile: false,
        maxCartonWeightKg: 25,
        saveScenario: false,
      },
    });
    assert.equal(badPack.status, 400);
  });

  it('ingests new SOP markdown into isolated KB and refuses ungrounded queries honestly', async () => {
    const uploadRes = await apiJson<{ id: string; chunkCount: number; status: string }>(
      '/knowledge/documents',
      {
        method: 'POST',
        token: supervisorToken,
        body: {
          title: 'SOP-099 Cryogenic Battery Handling',
          filename: 'SOP-099-cryogenic.md',
          category: 'Safety SOP',
          mimeType: 'text/markdown',
          content: '# Cryogenic Pack Handling\n\nAll lithium-thionyl packs require thermal glove inspection and storage below 15C in Zone Q.\n',
        },
      },
    );
    assert.equal(uploadRes.status, 201);
    assert.equal(uploadRes.data.status, 'INDEXED');
    assert.ok(uploadRes.data.chunkCount >= 1);

    const grounded = await apiJson<{ insufficientEvidence: boolean; citations: unknown[] }>('/knowledge/query', {
      method: 'POST',
      body: { question: 'What temperature and protective gear are required for lithium-thionyl packs?' },
    });
    assert.equal(grounded.status, 200);
    assert.equal(grounded.data.insufficientEvidence, false);
    assert.ok(grounded.data.citations.length >= 1);

    const ungrounded = await apiJson<{ insufficientEvidence: boolean; citations: unknown[] }>('/knowledge/query', {
      method: 'POST',
      body: { question: 'What is the orbital velocity of Neptune around the sun?' },
    });
    assert.equal(ungrounded.status, 200);
    assert.equal(ungrounded.data.insufficientEvidence, true);
    assert.equal(ungrounded.data.citations.length, 0);
  });

  it('applies 0008_system_event_feed, seeds 3-aisle 24-bin RIX-DEMO, and logs live AMR, inspection, and role-switch events', async () => {
    const status = await apiJson<{ migrationsApplied: string[] }>('/system/status');
    assert.equal(status.status, 200);
    assert.ok(status.data.migrationsApplied.includes('0008_system_event_feed'));

    const warehouses = await apiJson<Array<{ id: string; code: string; widthMeters: number }>>('/warehouses');
    const rix = warehouses.data.find((w) => w.code === 'RIX-DEMO')!;
    assert.equal(rix.widthMeters, 36);

    const bundle = await apiJson<{
      bins: Array<{ id: string; code: string; aisle: string }>;
      recentEvents: Array<{ id: string; category: string; title: string; createdAt: string }>;
    }>(`/warehouses/${rix.id}/bundle`);
    assert.equal(bundle.status, 200);
    assert.equal(bundle.data.bins.length, 24);
    assert.ok(bundle.data.bins.some((b) => b.aisle === 'Aisle 1'));
    assert.ok(bundle.data.bins.some((b) => b.aisle === 'Aisle 2'));
    assert.ok(bundle.data.bins.some((b) => b.aisle === 'Aisle 3'));
    assert.ok(bundle.data.recentEvents.length >= 5);

    // Trigger an explicit role switch and verify it appears in GET /api/v1/events
    const roleSwitchRes = await apiJson<{ token: string; role: string }>('/auth/session', {
      method: 'POST',
      body: { actor: 'Soren Lindqvist', role: 'ADMIN' },
    });
    assert.equal(roleSwitchRes.status, 201);

    const allEvents = await apiJson<Array<{ category: string; actor: string; actorRole: string; createdAt: string }>>(
      `/events?warehouseId=${rix.id}&limit=50`,
    );
    assert.equal(allEvents.status, 200);
    assert.ok(allEvents.data.some((e) => e.category === 'ROLE_SWITCH' && e.actorRole === 'ADMIN'));
    assert.ok(allEvents.data.some((e) => e.category === 'AMR_STATUS'));
    assert.ok(allEvents.data.some((e) => e.category === 'BIN_INSPECTION'));
    assert.ok(allEvents.data.some((e) => e.category === 'OBSERVATION'));
    assert.ok(allEvents.data.some((e) => e.category === 'AUDIT_EVENT'));

    const amrOnly = await apiJson<Array<{ category: string }>>(`/events?warehouseId=${rix.id}&category=AMR_STATUS`);
    assert.equal(amrOnly.status, 200);
    assert.ok(amrOnly.data.length >= 1);
    assert.ok(amrOnly.data.every((e) => e.category === 'AMR_STATUS'));
  });

  it('persists RECEIVE_AND_PUTAWAY and RELOCATE_HU transfers into expected_inventory, handling_units, and live AMR_STATUS events', async () => {
    const warehouses = await apiJson<Array<{ id: string; code: string }>>('/warehouses');
    const rix = warehouses.data.find((w) => w.code === 'RIX-DEMO')!;
    const before = await apiJson<{
      bins: Array<{ id: string; code: string; aisle: string }>;
      skus: Array<{ id: string; code: string }>;
      inventory: Array<{ binId: string; binCode: string; skuId: string; expectedQuantity: number }>;
    }>(`/warehouses/${rix.id}/bundle`);

    const binC02 = before.data.bins.find((b) => b.code === 'C-02')!;
    const binE02 = before.data.bins.find((b) => b.code === 'E-02')!;
    const sku002 = before.data.skus.find((s) => s.code === 'SKU-002')!;
    const c02BeforeQty =
      before.data.inventory.find((i) => i.binId === binC02.id && i.skuId === sku002.id)?.expectedQuantity ?? 0;

    // 1. Receive & Putaway via conveyor -> AMR-S02 into C-02 (Aisle 2)
    const putRes = await apiJson<{
      handlingUnitId: string;
      huCode: string;
      targetBinCode: string;
      targetAisle: string;
      status: string;
    }>(`/warehouses/${rix.id}/transfers`, {
      method: 'POST',
      token: supervisorToken,
      body: {
        mode: 'RECEIVE_AND_PUTAWAY',
        skuId: sku002.id,
        quantity: 5,
        targetBinId: binC02.id,
      },
    });
    assert.equal(putRes.status, 201);
    assert.equal(putRes.data.targetBinCode, 'C-02');
    assert.equal(putRes.data.targetAisle, 'Aisle 2');
    assert.equal(putRes.data.status, 'AVAILABLE');

    const mid = await apiJson<{
      inventory: Array<{ binId: string; skuId: string; expectedQuantity: number }>;
    }>(`/warehouses/${rix.id}/bundle`);
    const c02MidQty =
      mid.data.inventory.find((i) => i.binId === binC02.id && i.skuId === sku002.id)?.expectedQuantity ?? 0;
    assert.equal(c02MidQty, c02BeforeQty + 5);

    // 2. Relocate that HU from C-02 (Aisle 2) -> E-02 (Aisle 3)
    const relRes = await apiJson<{
      sourceBinCode: string;
      targetBinCode: string;
      targetAisle: string;
    }>(`/warehouses/${rix.id}/transfers`, {
      method: 'POST',
      token: supervisorToken,
      body: {
        mode: 'RELOCATE_HU',
        handlingUnitId: putRes.data.handlingUnitId,
        targetBinId: binE02.id,
      },
    });
    assert.equal(relRes.status, 200);
    assert.equal(relRes.data.sourceBinCode, 'C-02');
    assert.equal(relRes.data.targetBinCode, 'E-02');
    assert.equal(relRes.data.targetAisle, 'Aisle 3');

    const after = await apiJson<{
      inventory: Array<{ binId: string; skuId: string; expectedQuantity: number }>;
      recentEvents: Array<{ category: string; title: string }>;
    }>(`/warehouses/${rix.id}/bundle`);
    const c02AfterQty =
      after.data.inventory.find((i) => i.binId === binC02.id && i.skuId === sku002.id)?.expectedQuantity ?? 0;
    assert.equal(c02AfterQty, c02BeforeQty);
    assert.ok(after.data.recentEvents.some((e) => e.category === 'AMR_STATUS' && e.title.includes(putRes.data.huCode)));
  });

  it('supports stateless session verification across router instances and Vercel /tmp DB fallback', async () => {
    const { createApiApp } = await import('./app.js');
    const { getDbPath } = await import('./db.js');

    // 1. Stateless HMAC-signed session token verified by an independent app/router instance
    const app2 = createApiApp();
    let server2!: Server;
    let base2 = '';
    await new Promise<void>((resolve) => {
      server2 = app2.listen(0, '127.0.0.1', () => {
        const addr = server2.address();
        if (addr && typeof addr === 'object') {
          base2 = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    try {
      const healthRes = await fetch(`${base2}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { status: string };
      assert.equal(healthJson.status, 'ok');

      const statusRes = await fetch(`${base2}/api/v1/system/status`, {
        headers: { Authorization: `Bearer ${supervisorToken}` },
      });
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        activeOperator: { authenticated: boolean; role: string; actor: string };
      };
      assert.equal(statusJson.activeOperator.authenticated, true);
      assert.equal(statusJson.activeOperator.role, 'SUPERVISOR');
      assert.equal(statusJson.activeOperator.actor, 'Elena Rostova');

      const tamperedRes = await fetch(`${base2}/api/v1/audits`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${supervisorToken}tampered`,
        },
        body: JSON.stringify({ warehouseId: 'wh-rix-demo-0001', mode: 'SIMULATED' }),
      });
      assert.equal(tamperedRes.status, 401);

      const missingApiRes = await fetch(`${base2}/api/v1/does-not-exist`);
      assert.equal(missingApiRes.status, 404);
    } finally {
      await new Promise<void>((resolve) => server2.close(() => resolve()));
    }

    // 2. Vercel read-only filesystem fallback redirects relative/unset DB paths to os.tmpdir()
    const prevVercel = process.env.VERCEL;
    const prevDbPath = process.env.WARETRACE_DB_PATH;
    try {
      process.env.VERCEL = '1';
      delete process.env.WARETRACE_DB_PATH;
      assert.equal(getDbPath(), path.join(path.resolve(os.tmpdir()), 'waretrace.sqlite'));

      process.env.WARETRACE_DB_PATH = './data/waretrace.sqlite';
      assert.equal(getDbPath(), path.join(path.resolve(os.tmpdir()), 'waretrace.sqlite'));
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevDbPath === undefined) delete process.env.WARETRACE_DB_PATH;
      else process.env.WARETRACE_DB_PATH = prevDbPath;
    }
  });
});

