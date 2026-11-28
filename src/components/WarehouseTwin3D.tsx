import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  AuditFinding,
  Bin,
  ExpectedInventoryRecord,
  Rack,
  RobotWaypoint,
  Warehouse,
  Zone,
} from '../domain/types';
import type { AmrRuntimeState } from '../domain/amrStateMachine';
import { AMR_MIN_MAST_HEIGHT } from '../domain/amrStateMachine';
import {
  computeReceivingConveyorGeometry,
  SHUTTLE_TRAVEL_LIFT_HEIGHT,
  type PutawayShuttleState,
} from '../domain/putawayShuttleMachine';

export type TwinOverlayMode =
  | 'INVENTORY'
  | 'OCCUPANCY'
  | 'CAPACITY'
  | 'DISCREPANCIES'
  | 'MISSION_ROUTE'
  | 'AMR_OBSERVATIONS'
  | 'QUARANTINE';

export type CameraPreset =
  | 'ISOMETRIC'
  | 'TOP_DOWN'
  | 'RECEIVING'
  | 'AISLE_1'
  | 'AISLE_2'
  | 'AISLE_3'
  | 'FOCUS_BIN'
  | 'FOLLOW_AMR'
  | 'FOLLOW_SHUTTLE';

interface WarehouseTwin3DProps {
  warehouse: Warehouse;
  zones: Zone[];
  racks: Rack[];
  bins: Bin[];
  inventory: ExpectedInventoryRecord[];
  findings: AuditFinding[];
  selectedBinId: string | null;
  onSelectBin: (binId: string) => void;
  overlayMode: TwinOverlayMode;
  onOverlayChange: (mode: TwinOverlayMode) => void;
  amr: AmrRuntimeState;
  shuttle: PutawayShuttleState;
  cameraPreset: CameraPreset;
  onCameraPresetChange: (preset: CameraPreset) => void;
  force2D?: boolean;
}

const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _mouse = new THREE.Vector2();

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createFloorTexture(widthM: number, depthM: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 768;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#18212E';
  ctx.fillRect(0, 0, c.width, c.height);

  // Subtle concrete tile grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  const stepX = c.width / widthM;
  const stepZ = c.height / depthM;
  for (let x = 0; x <= widthM; x++) {
    ctx.beginPath();
    ctx.moveTo(x * stepX, 0);
    ctx.lineTo(x * stepX, c.height);
    ctx.stroke();
  }
  for (let z = 0; z <= depthM; z++) {
    ctx.beginPath();
    ctx.moveTo(0, z * stepZ);
    ctx.lineTo(c.width, z * stepZ);
    ctx.stroke();
  }

  // Subtle industrial speckle
  ctx.fillStyle = 'rgba(255,255,255,0.02)';
  for (let i = 0; i < 650; i++) {
    const rx = (i * 197) % c.width;
    const ry = (i * 313) % c.height;
    ctx.fillRect(rx, ry, 2, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createLabelTexture(text: string, accent = '#94A3B8'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, c.width - 8, c.height - 8);
  ctx.fillStyle = '#F8FAFC';
  ctx.font = 'bold 42px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 12, 64, 64, 62);
  grad.addColorStop(0, 'rgba(0,0,0,0.65)');
  grad.addColorStop(0.6, 'rgba(0,0,0,0.22)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds composite 10-part industrial telescopic-mast AMR (AMR-T01).
 * Bottom-center pivot at y = 0 so wheels sit flush on the concrete floor.
 */
function buildCompositeAmr(): {
  root: THREE.Group;
  mastMid: THREE.Mesh;
  mastInner: THREE.Group;
  cameraHead: THREE.Group;
  scanBeam: THREE.Mesh;
  beaconMat: THREE.MeshStandardMaterial;
  povAnchor: THREE.Object3D;
} {
  const root = new THREE.Group();
  root.name = 'AMR_T01';

  const chassisMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.55,
    roughness: 0.42,
  });
  const bumperMat = new THREE.MeshStandardMaterial({
    color: 0x0ea5a4,
    metalness: 0.25,
    roughness: 0.35,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.8,
    roughness: 0.28,
  });
  const brushedMastMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    metalness: 0.85,
    roughness: 0.22,
  });
  const wheelMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    metalness: 0.1,
    roughness: 0.88,
  });
  const hubMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    metalness: 0.75,
    roughness: 0.3,
  });

  // 1. Contact shadow disc
  const shadowDisc = new THREE.Mesh(
    new THREE.CircleGeometry(0.95, 24),
    new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.55,
    }),
  );
  shadowDisc.rotation.x = -Math.PI / 2;
  shadowDisc.position.y = 0.015;
  root.add(shadowDisc);

  // 2. Primary low industrial chassis hull
  const baseBody = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.28, 1.18), chassisMat);
  baseBody.position.y = 0.26;
  baseBody.castShadow = true;
  baseBody.receiveShadow = true;
  root.add(baseBody);

  // 3. Upper deck bevel plate
  const topDeck = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.06, 1.06), darkMetalMat);
  topDeck.position.y = 0.42;
  root.add(topDeck);

  // 4. Perimeter safety bumper strip (teal industrial trim)
  const bumper = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.07, 1.24), bumperMat);
  bumper.position.y = 0.17;
  root.add(bumper);

  // 5. Four differential-drive wheels + alloy hubs
  const wheelGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.09, 20);
  wheelGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.1, 14);
  hubGeo.rotateZ(Math.PI / 2);
  const wheelCoords: Array<[number, number]> = [
    [-0.47, 0.34],
    [0.47, 0.34],
    [-0.47, -0.34],
    [0.47, -0.34],
  ];
  for (const [wx, wz] of wheelCoords) {
    const w = new THREE.Mesh(wheelGeo, wheelMat);
    w.position.set(wx, 0.14, wz);
    root.add(w);
    const hub = new THREE.Mesh(hubGeo, hubMat);
    hub.position.set(wx, 0.14, wz);
    root.add(hub);
  }

  // 6. Front LiDAR & safety sensor housing
  const lidarHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.12, 20), darkMetalMat);
  lidarHousing.position.set(0, 0.49, 0.42);
  root.add(lidarHousing);
  const lidarLens = new THREE.Mesh(
    new THREE.CylinderGeometry(0.1, 0.1, 0.04, 20),
    new THREE.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x06b6d4, emissiveIntensity: 0.45, roughness: 0.15, metalness: 0.2 }),
  );
  lidarLens.position.set(0, 0.5, 0.42);
  root.add(lidarLens);

  // 7. Outer fixed mast column
  const mastOuter = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.72, 0.18), darkMetalMat);
  mastOuter.position.set(0, 0.78, -0.1);
  mastOuter.castShadow = true;
  root.add(mastOuter);

  // 8. Middle telescoping mast stage
  const mastMid = new THREE.Mesh(new THREE.BoxGeometry(0.13, 1.4, 0.13), brushedMastMat);
  mastMid.position.set(0, 0.78, -0.1);
  root.add(mastMid);

  // 9. Inner rising carriage + pan-tilt optical scanner head
  const mastInner = new THREE.Group();
  mastInner.position.set(0, AMR_MIN_MAST_HEIGHT, -0.1);
  root.add(mastInner);

  const innerPole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.35, 14), brushedMastMat);
  innerPole.position.y = -0.68;
  mastInner.add(innerPole);

  const cameraHead = new THREE.Group();
  cameraHead.position.set(0, 0.08, 0.14);
  mastInner.add(cameraHead);

  const camHousing = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.22), chassisMat);
  cameraHead.add(camHousing);

  const lensRing = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.07, 16), brushedMastMat);
  lensRing.rotation.x = Math.PI / 2;
  lensRing.position.set(0, 0, 0.12);
  cameraHead.add(lensRing);

  const lensGlass = new THREE.Mesh(
    new THREE.CircleGeometry(0.044, 16),
    new THREE.MeshStandardMaterial({ color: 0x14b8a6, emissive: 0x0ea5a4, emissiveIntensity: 0.5, roughness: 0.1 }),
  );
  lensGlass.position.set(0, 0, 0.156);
  cameraHead.add(lensGlass);

  // Simulated optical scan fan (visible only during SCANNING)
  const scanBeam = new THREE.Mesh(
    new THREE.ConeGeometry(0.58, 2.2, 4, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0x14b8a6,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  scanBeam.rotation.x = -Math.PI / 2;
  scanBeam.position.set(0, 0, 1.2);
  scanBeam.visible = false;
  cameraHead.add(scanBeam);

  // POV camera anchor slightly forward of scanner lens
  const povAnchor = new THREE.Object3D();
  povAnchor.position.set(0, 0, 0.22);
  cameraHead.add(povAnchor);

  // 10. Status beacon atop mast carriage
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0x14b8a6,
    emissive: 0x14b8a6,
    emissiveIntensity: 0.65,
    roughness: 0.2,
  });
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.1, 14), beaconMat);
  beacon.position.set(0, 0.22, -0.02);
  mastInner.add(beacon);

  // Unit ID decal on chassis side
  const idBadge = new THREE.Mesh(
    new THREE.PlaneGeometry(0.55, 0.18),
    new THREE.MeshBasicMaterial({ map: createLabelTexture('AMR-T01', '#14B8A6') }),
  );
  idBadge.position.set(0.47, 0.29, 0);
  idBadge.rotation.y = Math.PI / 2;
  root.add(idBadge);

  return { root, mastMid, mastInner, cameraHead, scanBeam, beaconMat, povAnchor };
}

/**
 * Builds composite 10-part industrial Putaway Shuttle AGV (AMR-S02) with
 * wheeled chassis, safety-blue fenders, directional headlights, LiDAR dome,
 * elevating scissor-lift fork deck, and removable cargo carton (visible ONLY when carrying).
 * Bottom-center pivot grounded at y = 0.
 */
function buildCompositePutawayShuttle(): {
  root: THREE.Group;
  liftGroup: THREE.Group;
  scissorStrutL: THREE.Mesh;
  scissorStrutR: THREE.Mesh;
  cargoGroup: THREE.Group;
  beaconMat: THREE.MeshStandardMaterial;
} {
  const root = new THREE.Group();
  root.name = 'AMR_S02_PUTAWAY';

  const chassisMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.58,
    roughness: 0.42,
  });
  const blueBodyMat = new THREE.MeshStandardMaterial({
    color: 0x0284c7,
    metalness: 0.42,
    roughness: 0.34,
  });
  const hazardMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    metalness: 0.25,
    roughness: 0.4,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    metalness: 0.82,
    roughness: 0.25,
  });
  const wheelMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    metalness: 0.1,
    roughness: 0.88,
  });

  // 1. Contact shadow disc
  const shadowDisc = new THREE.Mesh(
    new THREE.CircleGeometry(0.92, 24),
    new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.52,
    }),
  );
  shadowDisc.rotation.x = -Math.PI / 2;
  shadowDisc.position.y = 0.015;
  root.add(shadowDisc);

  // 2. Lower steel undercarriage
  const undercarriage = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.2, 1.2), chassisMat);
  undercarriage.position.y = 0.2;
  undercarriage.castShadow = true;
  undercarriage.receiveShadow = true;
  root.add(undercarriage);

  // 3. Safety-blue industrial side fenders & rear counterweight cowling
  const fenderL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, 1.18), blueBodyMat);
  fenderL.position.set(-0.44, 0.26, 0);
  root.add(fenderL);
  const fenderR = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, 1.18), blueBodyMat);
  fenderR.position.set(0.44, 0.26, 0);
  root.add(fenderR);
  const rearCowl = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.28, 0.26), blueBodyMat);
  rearCowl.position.set(0, 0.28, -0.5);
  root.add(rearCowl);

  // 4. Yellow safety corner bumpers
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.07, 0.08), hazardMat);
  frontBumper.position.set(0, 0.14, 0.61);
  root.add(frontBumper);
  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.07, 0.08), hazardMat);
  rearBumper.position.set(0, 0.14, -0.63);
  root.add(rearBumper);

  // 5. Four drive wheels + metallic hubs
  const wheelGeo = new THREE.CylinderGeometry(0.12, 0.12, 0.08, 18);
  wheelGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.09, 12);
  hubGeo.rotateZ(Math.PI / 2);
  for (const [wx, wz] of [
    [-0.49, 0.36],
    [0.49, 0.36],
    [-0.49, -0.36],
    [0.49, -0.36],
  ] as Array<[number, number]>) {
    const w = new THREE.Mesh(wheelGeo, wheelMat);
    w.position.set(wx, 0.12, wz);
    root.add(w);
    const hub = new THREE.Mesh(hubGeo, steelMat);
    hub.position.set(wx, 0.12, wz);
    root.add(hub);
  }

  // 6. Front headlights + LiDAR dome
  const lightMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe });
  for (const lx of [-0.32, 0.32]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 0.04), lightMat);
    lamp.position.set(lx, 0.26, 0.61);
    root.add(lamp);
  }
  const lidar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.08, 0.1, 0.09, 16),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.45, roughness: 0.2 }),
  );
  lidar.position.set(0, 0.44, -0.48);
  root.add(lidar);

  // 7. Side AMR-S02 decal plates
  const decalTex = createLabelTexture('AMR-S02', '#38BDF8');
  const decalMat = new THREE.MeshBasicMaterial({ map: decalTex });
  const decalR = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.17), decalMat);
  decalR.position.set(0.515, 0.27, 0);
  decalR.rotation.y = Math.PI / 2;
  root.add(decalR);
  const decalL = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.17), decalMat);
  decalL.position.set(-0.515, 0.27, 0);
  decalL.rotation.y = -Math.PI / 2;
  root.add(decalL);

  // 8. Extending hydraulic scissor-lift columns (scale dynamically with liftHeightMeters)
  const strutGeo = new THREE.BoxGeometry(0.08, 1.0, 0.09);
  const scissorStrutL = new THREE.Mesh(strutGeo, steelMat);
  scissorStrutL.position.set(-0.24, 0.36, -0.22);
  root.add(scissorStrutL);
  const scissorStrutR = new THREE.Mesh(strutGeo, steelMat);
  scissorStrutR.position.set(0.24, 0.36, -0.22);
  root.add(scissorStrutR);

  // 9. Elevating fork carriage & platform (y = shuttle.liftHeightMeters)
  const liftGroup = new THREE.Group();
  liftGroup.position.y = SHUTTLE_TRAVEL_LIFT_HEIGHT;
  root.add(liftGroup);

  const deckPlate = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.05, 0.86), chassisMat);
  deckPlate.position.set(0, 0, 0.04);
  liftGroup.add(deckPlate);

  // Twin brushed-steel putaway fork tines extending forward (+Z)
  for (const fx of [-0.22, 0.22]) {
    const fork = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.04, 0.94), steelMat);
    fork.position.set(fx, 0.03, 0.14);
    liftGroup.add(fork);
  }

  // Removable cargo assembly (pallet + cardboard carton + barcode strip) — ONLY visible when carryingCargo === true!
  const cargoGroup = new THREE.Group();
  cargoGroup.position.set(0, 0.05, 0.06);
  cargoGroup.visible = false;
  liftGroup.add(cargoGroup);

  const miniPallet = new THREE.Mesh(
    new THREE.BoxGeometry(0.7, 0.07, 0.72),
    new THREE.MeshStandardMaterial({ color: 0x92623a, roughness: 0.85, metalness: 0.05 }),
  );
  miniPallet.position.y = 0.035;
  cargoGroup.add(miniPallet);

  const cargoCarton = new THREE.Mesh(
    new THREE.BoxGeometry(0.6, 0.4, 0.62),
    new THREE.MeshStandardMaterial({ color: 0xd4a373, roughness: 0.78, metalness: 0.05 }),
  );
  cargoCarton.position.y = 0.27;
  cargoCarton.castShadow = true;
  cargoGroup.add(cargoCarton);

  const tapeStripe = new THREE.Mesh(
    new THREE.BoxGeometry(0.61, 0.05, 0.12),
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 }),
  );
  tapeStripe.position.set(0, 0.45, 0);
  cargoGroup.add(tapeStripe);

  // 10. Rear status beacon
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    emissive: 0x64748b,
    emissiveIntensity: 0.55,
    roughness: 0.2,
  });
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.11, 14), beaconMat);
  beacon.position.set(0, 0.54, -0.48);
  root.add(beacon);

  return { root, liftGroup, scissorStrutL, scissorStrutR, cargoGroup, beaconMat };
}

function getBinVisualColor(
  bin: Bin,
  expectedQty: number,
  quarantinedQty: number,
  findings: AuditFinding[],
  overlayMode: TwinOverlayMode,
  selectedBinId: string | null,
  amrTargetBinId: string | null,
): { hex: number; emissive: number; emissiveIntensity: number } {
  const openBinFindings = findings.filter(
    (f) => f.binId === bin.id && (f.state === 'OPEN' || f.state === 'IN_REVIEW' || f.state === 'ESCALATED'),
  );
  const hasShortage = openBinFindings.some((f) => f.findingType === 'MISSING');
  const hasOtherFinding = openBinFindings.some((f) => f.findingType !== 'INCOMPLETE_COVERAGE');
  const isSelected = bin.id === selectedBinId;
  const isAmrTarget = bin.id === amrTargetBinId;
  const util = bin.capacityUnits > 0 ? expectedQty / bin.capacityUnits : 0;

  if (overlayMode === 'DISCREPANCIES') {
    if (hasShortage) return { hex: 0xdc2626, emissive: 0x991b1b, emissiveIntensity: 0.65 };
    if (hasOtherFinding) return { hex: 0xd97706, emissive: 0x92400e, emissiveIntensity: 0.5 };
    return { hex: 0x334155, emissive: isSelected ? 0x0ea5a4 : 0x000000, emissiveIntensity: isSelected ? 0.35 : 0 };
  }

  if (overlayMode === 'QUARANTINE') {
    if (bin.isQuarantine || quarantinedQty > 0) {
      return { hex: 0xd97706, emissive: 0xb45309, emissiveIntensity: 0.6 };
    }
    return { hex: 0x263244, emissive: 0x000000, emissiveIntensity: 0 };
  }

  if (overlayMode === 'CAPACITY') {
    if (util >= 0.8) return { hex: 0xdc2626, emissive: 0x7f1d1d, emissiveIntensity: 0.4 };
    if (util >= 0.55) return { hex: 0xd97706, emissive: 0x78350f, emissiveIntensity: 0.3 };
    if (util > 0) return { hex: 0x0ea5a4, emissive: 0x115e59, emissiveIntensity: 0.22 };
    return { hex: 0x1e293b, emissive: 0x000000, emissiveIntensity: 0 };
  }

  if (overlayMode === 'OCCUPANCY') {
    return expectedQty > 0 || quarantinedQty > 0
      ? { hex: 0x0284c7, emissive: 0x075985, emissiveIntensity: 0.25 }
      : { hex: 0x1e293b, emissive: 0x000000, emissiveIntensity: 0 };
  }

  if (overlayMode === 'AMR_OBSERVATIONS' || overlayMode === 'MISSION_ROUTE') {
    if (isAmrTarget) return { hex: 0x14b8a6, emissive: 0x0d9488, emissiveIntensity: 0.65 };
    if (hasShortage) return { hex: 0xdc2626, emissive: 0x991b1b, emissiveIntensity: 0.5 };
    return { hex: 0x334155, emissive: isSelected ? 0x0ea5a4 : 0x000000, emissiveIntensity: isSelected ? 0.35 : 0 };
  }

  // Default INVENTORY mode still surfaces unresolved shortages clearly!
  if (hasShortage) return { hex: 0xdc2626, emissive: 0x7f1d1d, emissiveIntensity: 0.55 };
  if (hasOtherFinding) return { hex: 0xd97706, emissive: 0x78350f, emissiveIntensity: 0.4 };
  if (bin.isQuarantine) return { hex: 0xb45309, emissive: 0x78350f, emissiveIntensity: 0.25 };
  if (isSelected) return { hex: 0x14b8a6, emissive: 0x0f766e, emissiveIntensity: 0.45 };
  if (expectedQty > 0) return { hex: 0x475569, emissive: 0x000000, emissiveIntensity: 0 };
  return { hex: 0x1e293b, emissive: 0x000000, emissiveIntensity: 0 };
}

export const WarehouseTwin3D: React.FC<WarehouseTwin3DProps> = ({
  warehouse,
  zones,
  racks,
  bins,
  inventory,
  findings,
  selectedBinId,
  onSelectBin,
  overlayMode,
  onOverlayChange,
  amr,
  shuttle,
  cameraPreset,
  onCameraPresetChange,
  force2D = false,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const povCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const [view2D, setView2D] = useState(force2D);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  // Store live props in refs so WebGLRenderer mounts once and never resets on React state changes
  const propsRef = useRef({
    warehouse,
    zones,
    racks,
    bins,
    inventory,
    findings,
    selectedBinId,
    onSelectBin,
    overlayMode,
    amr,
    shuttle,
    cameraPreset,
  });
  propsRef.current = {
    warehouse,
    zones,
    racks,
    bins,
    inventory,
    findings,
    selectedBinId,
    onSelectBin,
    overlayMode,
    amr,
    shuttle,
    cameraPreset,
  };

  const sceneApiRef = useRef<{
    rebuildWarehouse: () => void;
    syncDynamicState: () => void;
    applyCameraPreset: (preset: CameraPreset) => void;
    requestRender: () => void;
  } | null>(null);

  const show2D = view2D || webglFailed;

  // Mount Three.js WebGLRenderer once
  useEffect(() => {
    if (show2D) return;
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth || 800, container.clientHeight || 520);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglFailed(true);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b111a);
    scene.fog = new THREE.FogExp2(0x0b111a, 0.015);

    // Mandatory studio environment map for crisp metallic reflections
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // Balanced warm/cool industrial lighting rig
    const hemi = new THREE.HemisphereLight(0xcbd5e1, 0x1e293b, 0.95);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff1dc, 1.55);
    keyLight.position.set(14, 22, 16);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.left = -20;
      keyLight.shadow.camera.right = 20;
      keyLight.shadow.camera.top = 18;
      keyLight.shadow.camera.bottom = -18;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.55);
    rimLight.position.set(-16, 12, -14);
    scene.add(rimLight);

    const camera = new THREE.PerspectiveCamera(
      46,
      (container.clientWidth || 800) / (container.clientHeight || 520),
      0.2,
      140,
    );
    camera.position.set(-16, 15, 17);

    const povCamera = new THREE.PerspectiveCamera(58, 16 / 10, 0.1, 30);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI / 2 - 0.06;
    controls.minDistance = 4;
    controls.maxDistance = 48;
    controls.target.set(0, 1.2, -1);
    controls.update();

    const warehouseGroup = new THREE.Group();
    scene.add(warehouseGroup);

    const routeGroup = new THREE.Group();
    scene.add(routeGroup);

    const shuttleRouteGroup = new THREE.Group();
    scene.add(shuttleRouteGroup);

    const amrModel = buildCompositeAmr();
    scene.add(amrModel.root);

    const shuttleModel = buildCompositePutawayShuttle();
    scene.add(shuttleModel.root);

    const binMeshes = new Map<string, THREE.Mesh>();
    const interactables: THREE.Object3D[] = [];
    let activeCameraGoal: { pos: THREE.Vector3; look: THREE.Vector3 } | null = null;

    controls.addEventListener('start', () => {
      activeCameraGoal = null;
    });

    function clearGroup(grp: THREE.Group) {
      while (grp.children.length > 0) {
        const child = grp.children[0];
        grp.remove(child);
      }
    }

    function rebuildWarehouse() {
      clearGroup(warehouseGroup);
      binMeshes.clear();
      interactables.length = 0;

      const { warehouse: wh, zones: zs, racks: rks, bins: bns, inventory: inv } = propsRef.current;

      // Floor slab
      const floorTex = createFloorTexture(wh.widthMeters, wh.depthMeters);
      floorTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(wh.widthMeters + 4, wh.depthMeters + 4),
        new THREE.MeshStandardMaterial({
          map: floorTex,
          color: 0xffffff,
          roughness: 0.82,
          metalness: 0.08,
        }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      warehouseGroup.add(floor);

      // Warehouse boundary walls + industrial dock roll-up shutter doors
      const wallMat = new THREE.MeshStandardMaterial({
        color: 0x162030,
        roughness: 0.72,
        metalness: 0.28,
      });
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(wh.widthMeters + 1.2, 6.0, 0.35), wallMat);
      backWall.position.set(0, 3.0, -wh.depthMeters / 2 - 0.5);
      warehouseGroup.add(backWall);

      const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.35, 6.0, wh.depthMeters + 1.2), wallMat);
      leftWall.position.set(-wh.widthMeters / 2 - 0.5, 3.0, 0);
      warehouseGroup.add(leftWall);

      // Roll-up dock bay shutters on north/back wall
      const shutterMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.55, roughness: 0.4 });
      const trimYellow = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.2 });
      const dockBayXs = [-10, 0, 10].filter((x) => Math.abs(x) < wh.widthMeters / 2 - 3);
      for (const bx of dockBayXs) {
        const door = new THREE.Mesh(new THREE.BoxGeometry(3.2, 3.6, 0.14), shutterMat);
        door.position.set(bx, 1.8, -wh.depthMeters / 2 - 0.28);
        warehouseGroup.add(door);
        const frameTop = new THREE.Mesh(new THREE.BoxGeometry(3.45, 0.18, 0.22), trimYellow);
        frameTop.position.set(bx, 3.68, -wh.depthMeters / 2 - 0.25);
        warehouseGroup.add(frameTop);
      }

      // Overhead steel roof trusses & hanging industrial LED high-bay luminaires
      const trussMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.7, roughness: 0.35 });
      const lampHousingMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.6, roughness: 0.3 });
      const lampGlowMat = new THREE.MeshBasicMaterial({ color: 0xdbeafe });
      for (let tz = -wh.depthMeters / 2 + 4; tz <= wh.depthMeters / 2 - 4; tz += 6) {
        const truss = new THREE.Mesh(new THREE.BoxGeometry(wh.widthMeters, 0.16, 0.16), trussMat);
        truss.position.set(0, 5.75, tz);
        warehouseGroup.add(truss);
        for (let lx = -wh.widthMeters / 2 + 5; lx <= wh.widthMeters / 2 - 5; lx += 8) {
          const housing = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.12, 0.42), lampHousingMat);
          housing.position.set(lx, 5.55, tz);
          warehouseGroup.add(housing);
          const diffuser = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.3), lampGlowMat);
          diffuser.rotation.x = Math.PI / 2;
          diffuser.position.set(lx, 5.48, tz);
          warehouseGroup.add(diffuser);
        }
      }

      // Floor safety lane striping (main cross-aisle + aisle guide corridors)
      const laneStripeMat = new THREE.MeshBasicMaterial({
        color: 0xeab308,
        transparent: true,
        opacity: 0.55,
      });
      const mainCrossNorth = new THREE.Mesh(new THREE.PlaneGeometry(wh.widthMeters - 2.5, 0.11), laneStripeMat);
      mainCrossNorth.rotation.x = -Math.PI / 2;
      mainCrossNorth.position.set(0, 0.032, 3.4);
      warehouseGroup.add(mainCrossNorth);

      const mainCrossSouth = new THREE.Mesh(new THREE.PlaneGeometry(wh.widthMeters - 2.5, 0.11), laneStripeMat);
      mainCrossSouth.rotation.x = -Math.PI / 2;
      mainCrossSouth.position.set(0, 0.032, 5.1);
      warehouseGroup.add(mainCrossSouth);

      // Note: Real A* routes for both AMR-T01 (teal) and AMR-S02 (sky-blue) are rendered dynamically only when active.

      // Zone floor markings (offset by y = 0.025 to avoid Z-fighting)
      for (const z of zs) {
        const zw = z.maxX - z.minX;
        const zd = z.maxZ - z.minZ;
        const colorHex =
          z.zoneType === 'QUARANTINE'
            ? 0xd97706
            : z.zoneType === 'RECEIVING'
            ? 0x16a34a
            : z.zoneType === 'DISPATCH'
            ? 0x6366f1
            : 0x0ea5a4;
        const zonePad = new THREE.Mesh(
          new THREE.PlaneGeometry(zw, zd),
          new THREE.MeshBasicMaterial({
            color: colorHex,
            transparent: true,
            opacity: z.zoneType === 'STORAGE' ? 0.055 : 0.14,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          }),
        );
        zonePad.rotation.x = -Math.PI / 2;
        zonePad.position.set((z.minX + z.maxX) / 2, 0.025, (z.minZ + z.maxZ) / 2);
        warehouseGroup.add(zonePad);

        // Floor zone sign plaque
        const sign = new THREE.Mesh(
          new THREE.PlaneGeometry(2.6, 0.78),
          new THREE.MeshBasicMaterial({ map: createLabelTexture(z.code, `#${colorHex.toString(16).padStart(6, '0')}`) }),
        );
        sign.rotation.x = -Math.PI / 2;
        sign.position.set((z.minX + z.maxX) / 2, 0.04, z.maxZ - 0.65);
        warehouseGroup.add(sign);

        // Quarantine wire-mesh safety fence posts & top rail
        if (z.zoneType === 'QUARANTINE') {
          const postMat = new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.5, roughness: 0.35 });
          const railMat = new THREE.MeshStandardMaterial({ color: 0xb45309, metalness: 0.4, roughness: 0.45 });
          const fenceH = 2.0;
          const cornersQ: Array<[number, number]> = [
            [z.minX, z.minZ],
            [z.maxX, z.minZ],
            [z.minX, z.maxZ],
            [z.maxX, z.maxZ],
          ];
          for (const [fx, fz] of cornersQ) {
            const p = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, fenceH, 8), postMat);
            p.position.set(fx, fenceH / 2, fz);
            warehouseGroup.add(p);
          }
          const sideRailL = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, zd), railMat);
          sideRailL.position.set(z.minX, fenceH - 0.1, (z.minZ + z.maxZ) / 2);
          warehouseGroup.add(sideRailL);
          const sideRailR = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, zd), railMat);
          sideRailR.position.set(z.maxX, fenceH - 0.1, (z.minZ + z.maxZ) / 2);
          warehouseGroup.add(sideRailR);
          const backRail = new THREE.Mesh(new THREE.BoxGeometry(zw, 0.06, 0.06), railMat);
          backRail.position.set((z.minX + z.maxX) / 2, fenceH - 0.1, z.maxZ);
          warehouseGroup.add(backRail);
        }

        // Detailed Inbound Receiving Roller Conveyor + Discharge Sensor + AMR-S02 Pickup Bay
        if (z.zoneType === 'RECEIVING') {
          const convGeom = computeReceivingConveyorGeometry(wh, zs);
          const frameMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.32 });
          const rollerMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.22 });
          const beltMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.82 });

          // Support legs
          const legGeo = new THREE.BoxGeometry(0.09, 0.72, 0.09);
          for (const lx of [-convGeom.convLength / 2 + 0.16, 0, convGeom.convLength / 2 - 0.16]) {
            for (const lz of [-convGeom.convWidth / 2 + 0.08, convGeom.convWidth / 2 - 0.08]) {
              const leg = new THREE.Mesh(legGeo, frameMat);
              leg.position.set(convGeom.convCenterX + lx, 0.36, convGeom.convCenterZ + lz);
              warehouseGroup.add(leg);
            }
          }

          // Side steel guard rails
          const railGeo = new THREE.BoxGeometry(convGeom.convLength, 0.14, 0.06);
          for (const rz of [-convGeom.convWidth / 2, convGeom.convWidth / 2]) {
            const rail = new THREE.Mesh(railGeo, frameMat);
            rail.position.set(convGeom.convCenterX, 0.73, convGeom.convCenterZ + rz);
            warehouseGroup.add(rail);
          }

          // Conveyor bed
          const bed = new THREE.Mesh(
            new THREE.BoxGeometry(convGeom.convLength - 0.06, 0.05, convGeom.convWidth - 0.1),
            beltMat,
          );
          bed.position.set(convGeom.convCenterX, 0.71, convGeom.convCenterZ);
          warehouseGroup.add(bed);

          // Metallic rollers spaced cleanly along the bed
          const rollerCount = 9;
          const rollerGeo = new THREE.CylinderGeometry(0.036, 0.036, convGeom.convWidth - 0.12, 10);
          rollerGeo.rotateX(Math.PI / 2);
          for (let rIdx = 0; rIdx < rollerCount; rIdx++) {
            const u = rIdx / (rollerCount - 1);
            const rx = convGeom.convCenterX - convGeom.convLength / 2 + 0.18 + u * (convGeom.convLength - 0.36);
            const roller = new THREE.Mesh(rollerGeo, rollerMat);
            roller.position.set(rx, 0.745, convGeom.convCenterZ);
            warehouseGroup.add(roller);
          }

          // Discharge end stop bumper + photo-eye sensor arch
          const stopBar = new THREE.Mesh(
            new THREE.BoxGeometry(0.06, 0.14, convGeom.convWidth - 0.08),
            new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.4, metalness: 0.25 }),
          );
          stopBar.position.set(convGeom.convCenterX + convGeom.convLength / 2 - 0.03, 0.81, convGeom.convCenterZ);
          warehouseGroup.add(stopBar);

          // Dedicated AMR-S02 Pickup & Standby Bay pad right beside conveyor discharge
          const shuttleBayPad = new THREE.Mesh(
            new THREE.BoxGeometry(1.55, 0.04, 1.55),
            new THREE.MeshStandardMaterial({ color: 0x0369a1, metalness: 0.4, roughness: 0.45 }),
          );
          shuttleBayPad.position.set(convGeom.pickupX, 0.025, convGeom.pickupZ);
          warehouseGroup.add(shuttleBayPad);

          const baySign = new THREE.Mesh(
            new THREE.PlaneGeometry(1.5, 0.42),
            new THREE.MeshBasicMaterial({ map: createLabelTexture('S02 PICKUP', '#38BDF8') }),
          );
          baySign.rotation.x = -Math.PI / 2;
          baySign.position.set(convGeom.pickupX, 0.055, convGeom.pickupZ + 1.02);
          warehouseGroup.add(baySign);
        }

        // Outbound Dispatch Operator Terminal & Staging Workstation inside Z-DSP
        if (z.zoneType === 'DISPATCH') {
          const desk = new THREE.Mesh(
            new THREE.BoxGeometry(1.5, 0.95, 0.85),
            new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.45, roughness: 0.5 }),
          );
          desk.position.set(z.maxX - 1.4, 0.475, z.minZ + 1.1);
          warehouseGroup.add(desk);
          const monitor = new THREE.Mesh(
            new THREE.BoxGeometry(0.7, 0.42, 0.06),
            new THREE.MeshBasicMaterial({ color: 0x0ea5a4 }),
          );
          monitor.position.set(z.maxX - 1.4, 1.24, z.minZ + 1.0);
          warehouseGroup.add(monitor);
        }
      }

      // Parked Electric Counterbalance Forklift near Dispatch/Receiving lane
      const forklift = new THREE.Group();
      const flBody = new THREE.Mesh(
        new THREE.BoxGeometry(1.05, 0.9, 1.65),
        new THREE.MeshStandardMaterial({ color: 0xea580c, metalness: 0.35, roughness: 0.4 }),
      );
      flBody.position.set(0, 0.62, 0);
      forklift.add(flBody);
      const flCage = new THREE.Mesh(
        new THREE.BoxGeometry(0.95, 1.05, 1.05),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, wireframe: true }),
      );
      flCage.position.set(0, 1.55, -0.1);
      forklift.add(flCage);
      const flMast = new THREE.Mesh(
        new THREE.BoxGeometry(0.75, 2.35, 0.14),
        new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.3 }),
      );
      flMast.position.set(0, 1.25, 0.88);
      forklift.add(flMast);
      for (const fx of [-0.24, 0.24]) {
        const tine = new THREE.Mesh(
          new THREE.BoxGeometry(0.1, 0.05, 1.05),
          new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.8, roughness: 0.25 }),
        );
        tine.position.set(fx, 0.16, 1.42);
        forklift.add(tine);
      }
      forklift.position.set(-5.2, 0, 7.6);
      forklift.rotation.y = Math.PI * 0.82;
      warehouseGroup.add(forklift);

      // Aisle floor stencil plaques (Aisle 1, 2, 3)
      const aisleXs = new Map<string, number[]>();
      for (const bin of bns) {
        if (bin.aisle.startsWith('Aisle')) {
          const list = aisleXs.get(bin.aisle) ?? [];
          list.push(bin.standoffX);
          aisleXs.set(bin.aisle, list);
        }
      }
      for (const [aisleName, xs] of aisleXs.entries()) {
        const avgX = xs.reduce((a, b) => a + b, 0) / xs.length;
        const aisleLabel = new THREE.Mesh(
          new THREE.PlaneGeometry(2.1, 0.62),
          new THREE.MeshBasicMaterial({ map: createLabelTexture(aisleName.toUpperCase(), '#38BDF8') }),
        );
        aisleLabel.rotation.x = -Math.PI / 2;
        aisleLabel.position.set(avgX, 0.042, 2.85);
        warehouseGroup.add(aisleLabel);
      }

      // AMR Charging Dock pad + Charger Pedestal
      const dockPad = new THREE.Mesh(
        new THREE.BoxGeometry(1.9, 0.06, 1.9),
        new THREE.MeshStandardMaterial({ color: 0x0f766e, metalness: 0.4, roughness: 0.4 }),
      );
      dockPad.position.set(wh.dockX, 0.03, wh.dockZ);
      warehouseGroup.add(dockPad);
      const chargerTower = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 1.35, 0.35),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.6, roughness: 0.35 }),
      );
      chargerTower.position.set(wh.dockX - 0.95, 0.675, wh.dockZ);
      warehouseGroup.add(chargerTower);
      const dockSign = new THREE.Mesh(
        new THREE.PlaneGeometry(1.5, 0.46),
        new THREE.MeshBasicMaterial({ map: createLabelTexture('AMR DOCK', '#14B8A6') }),
      );
      dockSign.rotation.x = -Math.PI / 2;
      dockSign.position.set(wh.dockX, 0.065, wh.dockZ + 1.25);
      warehouseGroup.add(dockSign);

      // Industrial steel racks (uprights + horizontal load beams + yellow end-cap safety bollards)
      const bollardGeo = new THREE.CylinderGeometry(0.08, 0.09, 0.85, 10);
      const bollardMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35, metalness: 0.25 });
      for (const rack of rks) {
        if (rack.levels >= 2) {
          for (const side of [-1, 1]) {
            const bollard = new THREE.Mesh(bollardGeo, bollardMat);
            bollard.position.set(rack.posX, 0.425, rack.posZ + side * (rack.depth / 2 + 0.35));
            warehouseGroup.add(bollard);
          }
        }
      }
      const uprightMat = new THREE.MeshStandardMaterial({
        color: 0x3b82f6,
        metalness: 0.65,
        roughness: 0.35,
      });
      const beamMat = new THREE.MeshStandardMaterial({
        color: 0xea580c,
        metalness: 0.4,
        roughness: 0.45,
      });

      for (const rack of rks) {
        const rackH = rack.levels * 1.3 + 0.35;
        const uprightGeo = new THREE.BoxGeometry(0.11, rackH, 0.11);
        const corners: Array<[number, number]> = [
          [-rack.width / 2, -rack.depth / 2],
          [rack.width / 2, -rack.depth / 2],
          [-rack.width / 2, rack.depth / 2],
          [rack.width / 2, rack.depth / 2],
          [-rack.width / 2, 0],
          [rack.width / 2, 0],
        ];
        for (const [cx, cz] of corners) {
          const post = new THREE.Mesh(uprightGeo, uprightMat);
          post.position.set(rack.posX + cx, rackH / 2, rack.posZ + cz);
          post.castShadow = true;
          warehouseGroup.add(post);
        }

        for (let lv = 0; lv < rack.levels; lv++) {
          const yBeam = 0.2 + lv * 1.3;
          const beam = new THREE.Mesh(new THREE.BoxGeometry(rack.width + 0.06, 0.08, rack.depth), beamMat);
          beam.position.set(rack.posX, yBeam, rack.posZ);
          warehouseGroup.add(beam);
        }
      }

      // Individually selectable storage bins with pallet + stacked cartons proportional to real stock
      const qtyByBin = new Map<string, { exp: number; qrn: number }>();
      for (const r of inv) {
        const cur = qtyByBin.get(r.binId) ?? { exp: 0, qrn: 0 };
        cur.exp += r.expectedQuantity;
        cur.qrn += r.quarantinedQuantity;
        qtyByBin.set(r.binId, cur);
      }

      const palletMat = new THREE.MeshStandardMaterial({
        color: 0x92623a,
        roughness: 0.85,
        metalness: 0.05,
      });
      const cartonMat = new THREE.MeshStandardMaterial({
        color: 0xc29563,
        roughness: 0.78,
        metalness: 0.05,
      });

      for (const bin of bns) {
        const q = qtyByBin.get(bin.id) ?? { exp: 0, qrn: 0 };
        const binMat = new THREE.MeshStandardMaterial({
          color: 0x475569,
          roughness: 0.5,
          metalness: 0.35,
          transparent: true,
          opacity: 0.86,
        });
        const binMesh = new THREE.Mesh(
          new THREE.BoxGeometry(bin.width * 0.94, bin.height * 0.86, bin.depth * 0.92),
          binMat,
        );
        binMesh.position.set(bin.posX, bin.posY, bin.posZ);
        binMesh.userData = { binId: bin.id, binCode: bin.code };
        binMesh.castShadow = true;
        binMesh.receiveShadow = true;
        warehouseGroup.add(binMesh);
        binMeshes.set(bin.id, binMesh);
        interactables.push(binMesh);

        // Wooden pallet base inside bin
        const pallet = new THREE.Mesh(
          new THREE.BoxGeometry(bin.width * 0.86, 0.1, bin.depth * 0.84),
          palletMat,
        );
        pallet.position.set(bin.posX, bin.posY - bin.height * 0.44, bin.posZ);
        warehouseGroup.add(pallet);

        // Cartons proportional to persisted quantity
        const totalUnits = q.exp + q.qrn;
        const boxCount = Math.min(6, Math.max(0, Math.ceil(totalUnits / 4)));
        for (let i = 0; i < boxCount; i++) {
          const col = i % 2;
          const row = Math.floor(i / 2);
          const box = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.32, 0.56), cartonMat);
          box.position.set(
            bin.posX + (col === 0 ? -0.26 : 0.26),
            bin.posY - 0.22 + (row >= 2 ? 0.34 : 0),
            bin.posZ + (row % 2 === 0 ? -0.38 : 0.38),
          );
          warehouseGroup.add(box);
        }

        // Front-facing crisp bin code label
        const labelFacingDir = bin.standoffX > bin.posX ? 1 : bin.standoffX < bin.posX ? -1 : 0;
        const label = new THREE.Mesh(
          new THREE.PlaneGeometry(0.92, 0.34),
          new THREE.MeshBasicMaterial({ map: createLabelTexture(bin.code, bin.isQuarantine ? '#D97706' : '#0EA5A4') }),
        );
        if (labelFacingDir !== 0) {
          label.position.set(bin.posX + labelFacingDir * (bin.width * 0.49), bin.posY + bin.height * 0.28, bin.posZ);
          label.rotation.y = labelFacingDir > 0 ? Math.PI / 2 : -Math.PI / 2;
        } else {
          label.position.set(bin.posX, bin.posY + bin.height * 0.28, bin.posZ - bin.depth * 0.48);
          label.rotation.y = Math.PI;
        }
        warehouseGroup.add(label);
      }
    }

    function rebuildRouteGroup(targetGroup: THREE.Group, waypoints: RobotWaypoint[], tubeHex: number, nodeHex: number) {
      clearGroup(targetGroup);
      if (waypoints.length < 2) return;
      const pts = waypoints.map((wp) => new THREE.Vector3(wp.x, 0.14, wp.z));
      const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.08);
      const tubeGeo = new THREE.TubeGeometry(curve, Math.max(12, waypoints.length * 8), 0.068, 8, false);
      const tubeMat = new THREE.MeshBasicMaterial({ color: tubeHex });
      targetGroup.add(new THREE.Mesh(tubeGeo, tubeMat));

      const nodeGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.045, 16);
      const nodeMat = new THREE.MeshBasicMaterial({ color: nodeHex });
      for (const wp of waypoints) {
        const m = new THREE.Mesh(nodeGeo, nodeMat);
        m.position.set(wp.x, 0.06, wp.z);
        targetGroup.add(m);
      }
    }

    // Event-driven Receiving Conveyor Carton (visible ONLY when a real HU is staged or moving on the belt)
    const dynamicEffectsGroup = new THREE.Group();
    scene.add(dynamicEffectsGroup);

    const conveyorCargoGroup = new THREE.Group();
    const convCarton = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.38, 0.56),
      new THREE.MeshStandardMaterial({ color: 0xd4a373, roughness: 0.76, metalness: 0.05 }),
    );
    convCarton.position.y = 0.19;
    convCarton.castShadow = true;
    conveyorCargoGroup.add(convCarton);
    const convLabelStrip = new THREE.Mesh(
      new THREE.BoxGeometry(0.57, 0.06, 0.16),
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 }),
    );
    convLabelStrip.position.set(0, 0.34, 0);
    conveyorCargoGroup.add(convLabelStrip);
    conveyorCargoGroup.visible = false;
    dynamicEffectsGroup.add(conveyorCargoGroup);

    // Animated route pulse markers gliding ONLY when AMR-T01 or AMR-S02 has an active planned A* route
    const routePulseBeads: THREE.Mesh[] = [];
    for (let i = 0; i < 4; i++) {
      const bead = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0x5eead4 }),
      );
      bead.visible = false;
      dynamicEffectsGroup.add(bead);
      routePulseBeads.push(bead);
    }

    const shuttlePulseBeads: THREE.Mesh[] = [];
    for (let i = 0; i < 4; i++) {
      const bead = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0x7dd3fc }),
      );
      bead.visible = false;
      dynamicEffectsGroup.add(bead);
      shuttlePulseBeads.push(bead);
    }

    let lastWaypointsKey = '';
    let lastShuttleWaypointsKey = '';

    function syncDynamicState() {
      const {
        warehouse: wh,
        zones: zs,
        bins: bns,
        inventory: inv,
        findings: fnds,
        overlayMode: mode,
        selectedBinId: selId,
        amr: bot,
        shuttle: sht,
      } = propsRef.current;

      const qtyByBin = new Map<string, { exp: number; qrn: number }>();
      for (const r of inv) {
        const cur = qtyByBin.get(r.binId) ?? { exp: 0, qrn: 0 };
        cur.exp += r.expectedQuantity;
        cur.qrn += r.quarantinedQuantity;
        qtyByBin.set(r.binId, cur);
      }

      const activeTargetBinId = bot.targetBinId ?? sht.activeJob?.targetBinId ?? null;

      for (const bin of bns) {
        const mesh = binMeshes.get(bin.id);
        if (!mesh) continue;
        const q = qtyByBin.get(bin.id) ?? { exp: 0, qrn: 0 };
        const style = getBinVisualColor(bin, q.exp, q.qrn, fnds, mode, selId, activeTargetBinId);
        const mat = mesh.material as THREE.MeshStandardMaterial;
        mat.color.setHex(style.hex);
        mat.emissive.setHex(style.emissive);
        mat.emissiveIntensity = style.emissiveIntensity;
      }

      // 1. Sync AMR-T01 pose & telescopic mast height
      amrModel.root.position.set(bot.x, 0, bot.z);
      amrModel.root.rotation.y = bot.headingRad;
      const mastH = Math.max(AMR_MIN_MAST_HEIGHT, bot.mastHeightMeters);
      amrModel.mastInner.position.y = mastH;
      const midH = Math.max(0.78, (mastH + 0.55) / 2);
      amrModel.mastMid.position.y = midH;
      amrModel.mastMid.scale.y = Math.max(0.5, mastH / 1.6);
      amrModel.scanBeam.visible = bot.state === 'SCANNING';

      const beaconColor =
        bot.state === 'ERROR'
          ? 0xdc2626
          : bot.state === 'PAUSED' || bot.state === 'OBSERVATION_READY'
          ? 0xd97706
          : bot.state === 'SCANNING' || bot.state === 'NAVIGATING' || bot.state === 'MAST_EXTENDING'
          ? 0x14b8a6
          : 0x64748b;
      amrModel.beaconMat.color.setHex(beaconColor);
      amrModel.beaconMat.emissive.setHex(beaconColor);

      const wpKey = bot.waypoints.map((w) => `${w.x},${w.z}`).join('|');
      if (wpKey !== lastWaypointsKey) {
        lastWaypointsKey = wpKey;
        rebuildRouteGroup(routeGroup, bot.waypoints, 0x14b8a6, 0x38bdf8);
      }

      // 2. Sync event-driven Putaway Shuttle (AMR-S02) pose, scissor-lift elevation, and cargo visibility
      shuttleModel.root.position.set(sht.x, 0, sht.z);
      shuttleModel.root.rotation.y = sht.headingRad;
      const liftY = Math.max(SHUTTLE_TRAVEL_LIFT_HEIGHT, sht.liftHeightMeters);
      shuttleModel.liftGroup.position.y = liftY;
      const strutHeight = Math.max(0.18, liftY - 0.24);
      shuttleModel.scissorStrutL.scale.y = strutHeight;
      shuttleModel.scissorStrutL.position.y = 0.24 + strutHeight / 2;
      shuttleModel.scissorStrutR.scale.y = strutHeight;
      shuttleModel.scissorStrutR.position.y = 0.24 + strutHeight / 2;

      // Cargo on shuttle deck is ONLY visible when actually carrying a real HU!
      shuttleModel.cargoGroup.visible = sht.carryingCargo;
      // Slide cargo smoothly off the forks into the target rack shelf during PLACING
      shuttleModel.cargoGroup.position.z = 0.06 + sht.placingOffset * 1.15;

      const shuttleBeaconHex =
        sht.phase === 'IDLE'
          ? 0x64748b
          : sht.phase === 'PLACING'
          ? 0x10b981
          : sht.phase === 'RETURNING' || sht.phase === 'LOWERING'
          ? 0xf59e0b
          : 0x38bdf8;
      shuttleModel.beaconMat.color.setHex(shuttleBeaconHex);
      shuttleModel.beaconMat.emissive.setHex(shuttleBeaconHex);

      // 3. Sync event-driven Receiving Conveyor carton (zero infinite looping)
      const convGeom = computeReceivingConveyorGeometry(wh, zs);
      if (convGeom.hasReceivingZone && sht.conveyorCartonVisible) {
        const clampedProg = Math.min(1, Math.max(0, sht.conveyorCartonProgress));
        const cx = convGeom.infeedX + (convGeom.dischargeX - convGeom.infeedX) * clampedProg;
        conveyorCargoGroup.position.set(cx, convGeom.beltTopY, convGeom.convCenterZ);
        conveyorCargoGroup.visible = true;
      } else {
        conveyorCargoGroup.visible = false;
      }

      // 4. Sync AMR-S02's real collision-free A* putaway route (only visible while active)
      const shtWpKey = sht.activeRouteWaypoints.map((w) => `${w.x},${w.z}`).join('|');
      if (shtWpKey !== lastShuttleWaypointsKey) {
        lastShuttleWaypointsKey = shtWpKey;
        rebuildRouteGroup(shuttleRouteGroup, sht.activeRouteWaypoints, 0x38bdf8, 0xf59e0b);
      }
    }

    function updateActiveVisualEffects(elapsedSec: number) {
      const { amr: bot, shuttle: sht } = propsRef.current;

      // Flowing pulse beads along AMR-T01's active planned A* route
      if (bot.waypoints.length >= 2) {
        routePulseBeads.forEach((bead, bIdx) => {
          const totalSegs = bot.waypoints.length - 1;
          const u = ((elapsedSec * 0.38 + bIdx / routePulseBeads.length) % 1 + 1) % 1;
          const segF = u * totalSegs;
          const sIdx = Math.min(totalSegs - 1, Math.floor(segF));
          const frac = segF - sIdx;
          const a = bot.waypoints[sIdx];
          const b = bot.waypoints[sIdx + 1];
          bead.position.set(a.x + (b.x - a.x) * frac, 0.2, a.z + (b.z - a.z) * frac);
          bead.visible = true;
        });
      } else {
        routePulseBeads.forEach((bead) => {
          bead.visible = false;
        });
      }

      // Flowing pulse beads along AMR-S02's active putaway A* route
      if (sht.activeRouteWaypoints.length >= 2 && sht.phase !== 'IDLE') {
        shuttlePulseBeads.forEach((bead, bIdx) => {
          const totalSegs = sht.activeRouteWaypoints.length - 1;
          const u = ((elapsedSec * 0.45 + bIdx / shuttlePulseBeads.length) % 1 + 1) % 1;
          const segF = u * totalSegs;
          const sIdx = Math.min(totalSegs - 1, Math.floor(segF));
          const frac = segF - sIdx;
          const a = sht.activeRouteWaypoints[sIdx];
          const b = sht.activeRouteWaypoints[sIdx + 1];
          bead.position.set(a.x + (b.x - a.x) * frac, 0.2, a.z + (b.z - a.z) * frac);
          bead.visible = true;
        });
      } else {
        shuttlePulseBeads.forEach((bead) => {
          bead.visible = false;
        });
      }

      // Sweeping optical scan beam animation during SCANNING
      if (bot.state === 'SCANNING') {
        amrModel.scanBeam.rotation.y = Math.sin(elapsedSec * 7.5) * 0.28;
      } else {
        amrModel.scanBeam.rotation.y = 0;
      }
    }

    function applyCameraPreset(preset: CameraPreset) {
      const { warehouse: wh, zones: zs, bins: bns, selectedBinId: selId, amr: bot, shuttle: sht } = propsRef.current;
      const isLarge = wh.widthMeters >= 32;
      if (preset === 'ISOMETRIC') {
        activeCameraGoal = isLarge
          ? { pos: new THREE.Vector3(-21, 18.5, 22), look: new THREE.Vector3(0.5, 1.0, -0.5) }
          : { pos: new THREE.Vector3(-16, 15, 17), look: new THREE.Vector3(0, 1.2, -1) };
      } else if (preset === 'TOP_DOWN') {
        activeCameraGoal = isLarge
          ? { pos: new THREE.Vector3(0, 32, 0.1), look: new THREE.Vector3(0, 0, 0) }
          : { pos: new THREE.Vector3(0, 26, 0.1), look: new THREE.Vector3(0, 0, 0) };
      } else if (preset === 'RECEIVING') {
        const convGeom = computeReceivingConveyorGeometry(wh, zs);
        activeCameraGoal = {
          pos: new THREE.Vector3(convGeom.pickupX - 4.2, 5.4, convGeom.pickupZ + 6.2),
          look: new THREE.Vector3((convGeom.convCenterX + convGeom.pickupX) / 2, 0.9, convGeom.convCenterZ),
        };
      } else if (preset === 'AISLE_1') {
        const ax = isLarge ? -9.25 : -4.5;
        activeCameraGoal = { pos: new THREE.Vector3(ax, 4.4, 8.8), look: new THREE.Vector3(ax, 1.8, -6.2) };
      } else if (preset === 'AISLE_2') {
        const ax = isLarge ? 0.75 : 5.9;
        activeCameraGoal = { pos: new THREE.Vector3(ax, 4.4, 8.8), look: new THREE.Vector3(ax, 1.8, -6.2) };
      } else if (preset === 'AISLE_3') {
        const ax = isLarge ? 10.75 : 5.9;
        activeCameraGoal = { pos: new THREE.Vector3(ax, 4.4, 8.8), look: new THREE.Vector3(ax, 1.8, -6.2) };
      } else if (preset === 'FOCUS_BIN') {
        const target = bns.find((b) => b.id === selId) ?? bns[0];
        if (target) {
          activeCameraGoal = {
            pos: new THREE.Vector3(target.standoffX + 3.2, target.posY + 2.6, target.standoffZ + 4.2),
            look: new THREE.Vector3(target.posX, target.posY, target.posZ),
          };
        }
      } else if (preset === 'FOLLOW_AMR') {
        activeCameraGoal = {
          pos: new THREE.Vector3(bot.x - 4.2, 4.8, bot.z + 5.2),
          look: new THREE.Vector3(bot.x, bot.mastHeightMeters, bot.z),
        };
      } else if (preset === 'FOLLOW_SHUTTLE') {
        activeCameraGoal = {
          pos: new THREE.Vector3(sht.x - 4.5, 5.2, sht.z + 5.5),
          look: new THREE.Vector3(sht.x, sht.liftHeightMeters + 0.4, sht.z),
        };
      }
      requestRender();
    }

    // Raycast click to select individual bin by stable UUID
    let downX = 0;
    let downY = 0;
    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };
    const onPointerUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      _mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_mouse, camera);
      const hits = _raycaster.intersectObjects(interactables, false);
      if (hits.length > 0) {
        const binId = hits[0].object.userData?.binId;
        if (typeof binId === 'string') {
          propsRef.current.onSelectBin(binId);
        }
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let lastTime = performance.now();
    let lastPovDraw = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (gl && typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 6);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 6);
      } else {
        frameId = window.setTimeout(cb, 80);
      }
    }

    function renderPovThumbnail(now: number) {
      const povCanvas = povCanvasRef.current;
      const bot = propsRef.current.amr;
      const shouldShowPov =
        bot.state === 'ALIGNING' ||
        bot.state === 'MAST_EXTENDING' ||
        bot.state === 'SCANNING' ||
        bot.state === 'OBSERVATION_READY';
      if (!povCanvas || !shouldShowPov || !bot.targetBinPos) return;
      if (now - lastPovDraw < (isSoftwareGl ? 350 : 120)) return;
      lastPovDraw = now;

      amrModel.root.updateMatrixWorld(true);
      amrModel.povAnchor.getWorldPosition(_targetPos);
      povCamera.position.copy(_targetPos);
      _targetLook.set(bot.targetBinPos.x, bot.targetBinPos.y, bot.targetBinPos.z);
      povCamera.lookAt(_targetLook);

      const prevW = renderer.domElement.width;
      const prevH = renderer.domElement.height;
      const povW = 240;
      const povH = 150;
      renderer.setScissorTest(true);
      renderer.setViewport(0, 0, povW, povH);
      renderer.setScissor(0, 0, povW, povH);
      renderer.render(scene, povCamera);

      const ctx = povCanvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, povCanvas.width, povCanvas.height);
        // Copy rendered lower-left viewport region into POV canvas
        ctx.drawImage(
          renderer.domElement,
          0,
          prevH - povH * renderer.getPixelRatio(),
          povW * renderer.getPixelRatio(),
          povH * renderer.getPixelRatio(),
          0,
          0,
          povCanvas.width,
          povCanvas.height,
        );
      }

      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, prevW / renderer.getPixelRatio(), prevH / renderer.getPixelRatio());
    }

    function requestRender() {
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame((now) => {
        renderDirty = false;
        const dt = Math.min(0.1, (now - lastTime) / 1000);
        lastTime = now;

        syncDynamicState();
        updateActiveVisualEffects(now / 1000);

        const curAmr = propsRef.current.amr;
        const curShuttle = propsRef.current.shuttle;
        const hasActiveAnimation =
          curAmr.waypoints.length >= 2 ||
          curAmr.state === 'SCANNING' ||
          curShuttle.phase !== 'IDLE';

        let needsFollowup = !isSoftwareGl && hasActiveAnimation;
        if (activeCameraGoal) {
          const factor = isSoftwareGl ? 1 : 1 - Math.exp(-6 * dt);
          camera.position.lerp(activeCameraGoal.pos, factor);
          controls.target.lerp(activeCameraGoal.look, factor);
          if (camera.position.distanceTo(activeCameraGoal.pos) < 0.08) {
            camera.position.copy(activeCameraGoal.pos);
            controls.target.copy(activeCameraGoal.look);
            activeCameraGoal = null;
          } else {
            needsFollowup = true;
          }
        }

        if (propsRef.current.cameraPreset === 'FOLLOW_AMR') {
          _targetLook.set(curAmr.x, curAmr.mastHeightMeters, curAmr.z);
          controls.target.lerp(_targetLook, 0.15);
        } else if (propsRef.current.cameraPreset === 'FOLLOW_SHUTTLE') {
          _targetLook.set(curShuttle.x, curShuttle.liftHeightMeters + 0.35, curShuttle.z);
          controls.target.lerp(_targetLook, 0.15);
        }

        controls.update();
        renderPovThumbnail(now);
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty || needsFollowup) {
            requestRender();
          }
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    controls.addEventListener('change', requestRender);

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth || 800;
      const h = container.clientHeight || 520;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    resizeObserver.observe(container);

    rebuildWarehouse();
    applyCameraPreset(propsRef.current.cameraPreset);
    syncDynamicState();
    updateActiveVisualEffects(performance.now() / 1000);
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    requestRender();

    sceneApiRef.current = {
      rebuildWarehouse,
      syncDynamicState,
      applyCameraPreset,
      requestRender,
    };

    return () => {
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      controls.dispose();
      renderer.dispose();
      sceneApiRef.current = null;
    };
  }, [show2D]);

  // Rebuild geometry when warehouse or inventory structure changes
  useEffect(() => {
    sceneApiRef.current?.rebuildWarehouse();
    sceneApiRef.current?.syncDynamicState();
    sceneApiRef.current?.requestRender();
  }, [warehouse.id, bins.length, inventory]);

  // Sync dynamic colors, AMR pose, mast, shuttle pose/lift/cargo, conveyor, routes
  useEffect(() => {
    sceneApiRef.current?.syncDynamicState();
    sceneApiRef.current?.requestRender();
  }, [overlayMode, selectedBinId, findings, amr, shuttle]);

  // Smooth camera presets
  useEffect(() => {
    sceneApiRef.current?.applyCameraPreset(cameraPreset);
  }, [cameraPreset]);

  const showPovHud =
    amr.state === 'ALIGNING' ||
    amr.state === 'MAST_EXTENDING' ||
    amr.state === 'SCANNING' ||
    amr.state === 'OBSERVATION_READY';

  const overlayButtons: Array<{ id: TwinOverlayMode; label: string }> = [
    { id: 'INVENTORY', label: 'Inventory' },
    { id: 'OCCUPANCY', label: 'Occupancy' },
    { id: 'CAPACITY', label: 'Capacity' },
    { id: 'DISCREPANCIES', label: 'Discrepancies' },
    { id: 'MISSION_ROUTE', label: 'Mission Route' },
    { id: 'AMR_OBSERVATIONS', label: 'AMR Target' },
    { id: 'QUARANTINE', label: 'Quarantine' },
  ];

  const cameraButtons: Array<{ id: CameraPreset; label: string }> = [
    { id: 'ISOMETRIC', label: 'Isometric' },
    { id: 'TOP_DOWN', label: 'Top-Down' },
    { id: 'RECEIVING', label: 'Receiving' },
    { id: 'AISLE_1', label: 'Aisle 1' },
    { id: 'AISLE_2', label: 'Aisle 2' },
    { id: 'AISLE_3', label: 'Aisle 3' },
    { id: 'FOCUS_BIN', label: 'Focus Bin' },
    { id: 'FOLLOW_AMR', label: 'AMR-T01' },
    { id: 'FOLLOW_SHUTTLE', label: 'AMR-S02' },
  ];

  const convGeom2D = computeReceivingConveyorGeometry(warehouse, zones);
  const convBoxX2D =
    convGeom2D.infeedX + (convGeom2D.dischargeX - convGeom2D.infeedX) * Math.min(1, Math.max(0, shuttle.conveyorCartonProgress));

  return (
    <div
      data-testid="warehouse-twin-viewport"
      data-amr-state={amr.state}
      data-shuttle-phase={shuttle.phase}
      data-shuttle-carrying={shuttle.carryingCargo ? 'true' : 'false'}
      data-conveyor-running={shuttle.conveyorBeltRunning ? 'true' : 'false'}
      className="relative w-full h-[540px] rounded-lg border border-[#233044] bg-[#0B111A] overflow-hidden select-none"
    >
      {/* 3D WebGL mount (kept alive & hidden in 2D mode to avoid context churn) */}
      <div
        key="twin-3d-canvas-host"
        ref={mountRef}
        className={show2D ? 'hidden' : 'w-full h-full'}
      />

      {/* Accessible 2D SVG floorplan fallback */}
      {show2D && (
        <div
          key="twin-2d-floorplan"
          className="w-full h-full flex flex-col items-center justify-between bg-[#0D1522] pt-14 pb-20 px-4 gap-2"
        >
          <div className="w-full flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>
              2D Schematic Floorplan ({warehouse.code}) · {warehouse.widthMeters}m × {warehouse.depthMeters}m
              {webglFailed ? ' · WebGL unavailable fallback active' : ''}
            </span>
            <span className="font-mono tabular-nums text-teal-400">
              AMR-T01 ({amr.x.toFixed(1)}, {amr.z.toFixed(1)}) · AMR-S02 ({shuttle.x.toFixed(1)}, {shuttle.z.toFixed(1)}) [{shuttle.phase}]
            </span>
          </div>
          <svg
            viewBox={`${-warehouse.widthMeters / 2 - 1} ${-warehouse.depthMeters / 2 - 1} ${warehouse.widthMeters + 2} ${warehouse.depthMeters + 2}`}
            className="w-full flex-1 min-h-0 border border-[#233044] rounded bg-[#0B111A]"
            role="img"
            aria-label={`Interactive 2D warehouse map for ${warehouse.code}`}
          >
            {/* Zones */}
            {zones.map((z) => (
              <g key={z.id}>
                <rect
                  x={z.minX}
                  y={z.minZ}
                  width={z.maxX - z.minX}
                  height={z.maxZ - z.minZ}
                  fill={
                    z.zoneType === 'QUARANTINE'
                      ? '#78350F33'
                      : z.zoneType === 'RECEIVING'
                      ? '#14532D33'
                      : z.zoneType === 'DISPATCH'
                      ? '#312E8133'
                      : '#0F172A'
                  }
                  stroke={
                    z.zoneType === 'QUARANTINE'
                      ? '#D97706'
                      : z.zoneType === 'RECEIVING'
                      ? '#16A34A'
                      : z.zoneType === 'DISPATCH'
                      ? '#6366F1'
                      : '#1E293B'
                  }
                  strokeWidth={0.12}
                />
                <text x={z.minX + 0.4} y={z.minZ + 0.9} fill="#64748B" fontSize="0.6" fontFamily="JetBrains Mono">
                  {z.code}
                </text>
              </g>
            ))}

            {/* Receiving Roller Conveyor + Staged/Active Carton */}
            {convGeom2D.hasReceivingZone && (
              <g>
                <rect
                  x={convGeom2D.convCenterX - convGeom2D.convLength / 2}
                  y={convGeom2D.convCenterZ - convGeom2D.convWidth / 2}
                  width={convGeom2D.convLength}
                  height={convGeom2D.convWidth}
                  fill="#1E293B"
                  stroke="#475569"
                  strokeWidth={0.1}
                  rx={0.08}
                />
                {shuttle.conveyorCartonVisible && (
                  <rect
                    x={convBoxX2D - 0.28}
                    y={convGeom2D.convCenterZ - 0.28}
                    width={0.56}
                    height={0.56}
                    fill="#D4A373"
                    stroke="#F8FAFC"
                    strokeWidth={0.07}
                    rx={0.05}
                  />
                )}
              </g>
            )}

            {/* AMR-T01 Planned A* route */}
            {amr.waypoints.length >= 2 && (
              <polyline
                fill="none"
                stroke="#14B8A6"
                strokeWidth={0.18}
                strokeDasharray="0.35 0.2"
                points={amr.waypoints.map((w) => `${w.x},${w.z}`).join(' ')}
              />
            )}

            {/* AMR-S02 Active Event-Driven Putaway A* Route (only shown while transporting/returning) */}
            {shuttle.activeRouteWaypoints.length >= 2 && shuttle.phase !== 'IDLE' && (
              <polyline
                fill="none"
                stroke="#38BDF8"
                strokeWidth={0.18}
                strokeDasharray="0.4 0.2"
                points={shuttle.activeRouteWaypoints.map((w) => `${w.x},${w.z}`).join(' ')}
              />
            )}

            {/* Clickable Bins */}
            {bins.map((bin) => {
              const exp = inventory
                .filter((r) => r.binId === bin.id)
                .reduce((a, b) => a + b.expectedQuantity, 0);
              const qrn = inventory
                .filter((r) => r.binId === bin.id)
                .reduce((a, b) => a + b.quarantinedQuantity, 0);
              const style = getBinVisualColor(
                bin,
                exp,
                qrn,
                findings,
                overlayMode,
                selectedBinId,
                amr.targetBinId ?? shuttle.activeJob?.targetBinId ?? null,
              );
              const fillHex = `#${style.hex.toString(16).padStart(6, '0')}`;
              const isSel = bin.id === selectedBinId;
              return (
                <g
                  key={bin.id}
                  onClick={() => onSelectBin(bin.id)}
                  style={{ cursor: 'pointer' }}
                >
                  <rect
                    x={bin.posX - bin.width / 2}
                    y={bin.posZ - bin.depth / 2 + (bin.level - 1) * 0.14}
                    width={bin.width}
                    height={bin.depth * 0.85}
                    fill={fillHex}
                    stroke={isSel ? '#F8FAFC' : '#0B111A'}
                    strokeWidth={isSel ? 0.16 : 0.06}
                    rx={0.1}
                  />
                  <text
                    x={bin.posX}
                    y={bin.posZ + 0.15}
                    textAnchor="middle"
                    fill="#F8FAFC"
                    fontSize="0.48"
                    fontFamily="JetBrains Mono"
                  >
                    {bin.code}
                  </text>
                </g>
              );
            })}

            {/* AMR-T01 Charging Dock & AMR-S02 Pickup Bay */}
            <rect x={warehouse.dockX - 0.8} y={warehouse.dockZ - 0.8} width={1.6} height={1.6} fill="#0F766E55" stroke="#14B8A6" strokeWidth={0.1} />
            <rect x={shuttle.dockX - 0.72} y={shuttle.dockZ - 0.72} width={1.44} height={1.44} fill="#0369A155" stroke="#38BDF8" strokeWidth={0.1} />

            {/* AMR-T01 live marker */}
            <g transform={`translate(${amr.x}, ${amr.z})`}>
              <circle r={0.55} fill="#14B8A6" stroke="#F8FAFC" strokeWidth={0.12} />
              <text y={-0.8} textAnchor="middle" fill="#14B8A6" fontSize="0.52" fontFamily="JetBrains Mono">
                T01
              </text>
            </g>

            {/* AMR-S02 Putaway Shuttle live marker */}
            <g transform={`translate(${shuttle.x}, ${shuttle.z})`}>
              <rect x={-0.5} y={-0.55} width={1.0} height={1.1} rx={0.15} fill="#0284C7" stroke="#F8FAFC" strokeWidth={0.1} />
              {shuttle.carryingCargo && (
                <rect x={-0.28} y={-0.28} width={0.56} height={0.56} rx={0.05} fill="#D4A373" stroke="#FEF3C7" strokeWidth={0.06} />
              )}
              <text y={-0.82} textAnchor="middle" fill="#38BDF8" fontSize="0.5" fontFamily="JetBrains Mono">
                S02
              </text>
            </g>
          </svg>
        </div>
      )}

      {/* Top-Left minimal contextual header (solid dark surface, zero backdrop-blur over WebGL) */}
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-2 bg-[#0B111A]/90 border border-[#233044] rounded-md px-3 py-1.5 text-xs">
        <span className="font-mono font-semibold text-slate-100">{warehouse.code}</span>
        <span className="text-slate-600">·</span>
        <span className="font-mono text-amber-400">AMR-T01: {amr.state}</span>
        <span className="text-slate-600">·</span>
        <span className="font-mono text-sky-400">
          AMR-S02: {shuttle.phase === 'IDLE' ? 'STANDBY (EMPTY)' : `${shuttle.phase}${shuttle.activeJob?.targetBinCode ? ` → ${shuttle.activeJob.targetBinCode}` : ''}`}
        </span>
        <button
          type="button"
          onClick={() => setView2D((v) => !v)}
          className="ml-1 px-2 py-0.5 rounded bg-[#1A2332] hover:bg-[#233044] text-slate-200 border border-[#2D3E56] whitespace-nowrap shrink-0 cursor-pointer"
        >
          {show2D ? 'Switch to 3D' : '2D Plan'}
        </button>
      </div>

      {/* Simulated AMR Mast POV Viewport (appears during Align / Extend / Scan / Observation Ready) */}
      {showPovHud && (
        <div
          data-testid="amr-pov-viewport"
          className="absolute top-3 right-3 z-10 w-[256px] rounded-md border border-teal-500/60 bg-[#0B111A]/95 overflow-hidden"
        >
          <div className="flex items-center justify-between px-2.5 py-1 border-b border-[#233044] text-[11px] font-mono">
            <span className="text-teal-400">SIMULATED POV CAM</span>
            <span className="text-slate-400 tabular-nums">H: {amr.mastHeightMeters.toFixed(2)}m</span>
          </div>
          <div className="relative h-[140px] bg-[#0F172A] flex items-center justify-center">
            {!show2D ? (
              <canvas ref={povCanvasRef} width={240} height={140} className="w-full h-full block" />
            ) : (
              <div className="text-center px-3">
                <div className="font-mono text-xs text-teal-400">OPTICAL SCANNER RETICLE</div>
                <div className="font-mono text-sm text-white mt-1">
                  {amr.targetBinCode} · {amr.targetSkuCode}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">2D mode synthetic optical lock</div>
              </div>
            )}
            {/* Subtle reticle overlay */}
            <div className="pointer-events-none absolute inset-3 border border-teal-400/40 rounded-sm">
              <div className="absolute bottom-1 left-1.5 right-1.5 bg-[#0B111A]/85 px-1.5 py-0.5 text-[10px] font-mono text-slate-200 truncate">
                {amr.observation
                  ? amr.observation.cameraLabelRead
                  : `LOCKING ${amr.targetBinCode ?? ''} (${Math.round(amr.scanProgress * 100)}%)`}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Unified Bottom Control Dock */}
      <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 z-10 max-w-[96%] flex flex-col items-center">
        <button
          type="button"
          onClick={() => setDockCollapsed((c) => !c)}
          className="mb-1 px-2.5 py-0.5 text-[11px] font-medium text-slate-300 bg-[#111824] border border-[#233044] rounded hover:text-white cursor-pointer whitespace-nowrap"
        >
          {dockCollapsed ? 'Show Twin Controls' : 'Hide Controls'}
        </button>

        {!dockCollapsed && (
          <div className="bg-[#111824]/95 border border-[#233044] rounded-lg px-2.5 py-1.5 flex flex-col items-center gap-1 max-w-full">
            <div
              className="flex items-center justify-center gap-1 flex-nowrap overflow-x-auto max-w-full"
              role="group"
              aria-label="Operational Overlays"
            >
              {overlayButtons.map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => onOverlayChange(btn.id)}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    overlayMode === btn.id
                      ? 'bg-teal-600 text-white'
                      : 'text-slate-300 hover:bg-[#1A2332] hover:text-white'
                  }`}
                >
                  {btn.label}
                </button>
              ))}
            </div>
            {!show2D && (
              <div
                className="flex items-center justify-center gap-1 flex-nowrap overflow-x-auto max-w-full pt-1 border-t border-[#233044]/70"
                role="group"
                aria-label="Camera Presets"
              >
                {cameraButtons.map((cam) => (
                  <button
                    key={cam.id}
                    type="button"
                    onClick={() => onCameraPresetChange(cam.id)}
                    className={`px-1.5 py-0.5 text-[11px] rounded whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      cameraPreset === cam.id
                        ? 'bg-[#233044] text-teal-300 border border-teal-500/40'
                        : 'text-slate-400 hover:bg-[#1A2332] hover:text-slate-200'
                    }`}
                  >
                    {cam.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
