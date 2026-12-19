// Garage Workshop Equipment:
// 1. Heavy-duty Asymmetric 2-Post Hydraulic Car Lift framing the hero bay (raises the car smoothly for
//    damage repairs, oil changes, scheduled services, or manual undercarriage inspection).
// 2. Rolling 2-Ton Hydraulic Shop Engine Crane ("cherry picker") with extending jib, chrome hydraulic ram,
//    load leveler chain, 11 distinct 3D engine architectures (matching every SwapId in nightRunners.ts),
//    and a realistic 7-stage engine swap choreography:
//      open hood -> roll empty crane in -> hook & pull old engine out -> swap at side bay ->
//      roll new engine in -> drop into bay & fire up -> retract crane & close hood.
import * as THREE from 'three/webgpu';
import { loadGLTF } from '../loaders';
import { pubUrl } from '../../assetBase';
import type { SwapId } from '../../nightRunners';

const LIFT_MAX_M = 1.28;
const POST_X = 2.48;
const POST_Z = -0.22;
const POST_H = 3.78;

const CRANE_PARK_POS = new THREE.Vector3(-3.85, 0, 2.75);
const CRANE_PARK_YAW = 0.62;
const CRANE_BAY_YAW = Math.PI;

export type SwapStage =
  | 'idle'
  | 'open_hood'
  | 'attach_old'
  | 'pull_old'
  | 'swap_at_stand'
  | 'bring_new'
  | 'drop_new'
  | 'close_hood';

interface EnginePalette {
  alum: THREE.MeshStandardMaterial;
  darkSteel: THREE.MeshStandardMaterial;
  midSteel: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  valveRed: THREE.MeshStandardMaterial;
  valveBlue: THREE.MeshStandardMaterial;
  valveGold: THREE.MeshStandardMaterial;
  carbon: THREE.MeshStandardMaterial;
  bronze: THREE.MeshStandardMaterial;
  orange: THREE.MeshStandardMaterial;
  green: THREE.MeshStandardMaterial;
}

/**
 * Build a distinct 3D miniature engine block matching the selected SwapId architecture
 * (Inline-6 Turbo, Twin-Turbo V6, Boxer Flat-6, Motorsport Flat-8, Flat-Plane V8, Hot-V Twin-Turbo V8,
 * Supercharged Blower V8, NA V10 Screamer, 65° F1 V12, Quad-Rotor 26B, or OEM Factory Block).
 */
function buildEngineAssembly(swap: SwapId, p: EnginePalette, trackGeo: (g: THREE.BufferGeometry) => THREE.BufferGeometry): THREE.Group {
  const root = new THREE.Group();
  root.name = `engine_block_${swap}`;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(trackGeo(geo), mat);
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx, ry, rz);
    root.add(m);
    return m;
  };
  const addTurbo = (x: number, y: number, z: number, scale = 1) => {
    // Compressor snail (polished chrome) + turbine housing (bronze heat-cycled cast)
    add(new THREE.TorusGeometry(0.068 * scale, 0.032 * scale, 10, 18), p.chrome, x, y, z + 0.035 * scale, 0, Math.PI / 2, 0);
    add(new THREE.CylinderGeometry(0.036 * scale, 0.044 * scale, 0.055 * scale, 12), p.darkSteel, x, y, z, Math.PI / 2, 0, 0);
    add(new THREE.TorusGeometry(0.060 * scale, 0.028 * scale, 10, 16), p.bronze, x, y, z - 0.038 * scale, 0, Math.PI / 2, 0);
  };
  const addPulleys = (frontZ: number) => {
    add(new THREE.CylinderGeometry(0.068, 0.068, 0.038, 14), p.midSteel, 0, -0.05, frontZ, Math.PI / 2, 0, 0);
    add(new THREE.CylinderGeometry(0.044, 0.044, 0.036, 12), p.chrome, 0.11, 0.08, frontZ, Math.PI / 2, 0, 0);
    add(new THREE.CylinderGeometry(0.044, 0.044, 0.036, 12), p.chrome, -0.11, 0.08, frontZ, Math.PI / 2, 0, 0);
  };

  if (swap === 'rotary_4') {
    // 2.6L Quad-Rotor 26B: 4 stacked peanut-shaped rotor housings + 4 tall Le Mans telescopic trumpets!
    add(new THREE.BoxGeometry(0.26, 0.10, 0.62), p.darkSteel, 0, -0.17, 0);
    for (let i = 0; i < 4; i++) {
      const z = -0.225 + i * 0.15;
      // Alternating epitrochoid-inspired rotor housing (twin overlapping cylinders + side iron plates)
      add(new THREE.CylinderGeometry(0.145, 0.145, 0.082, 18), p.alum, 0, 0.04, z, Math.PI / 2, 0, 0);
      add(new THREE.CylinderGeometry(0.13, 0.13, 0.084, 16), p.alum, 0, -0.04, z, Math.PI / 2, 0, 0);
      add(new THREE.BoxGeometry(0.31, 0.25, 0.032), p.darkSteel, 0, 0, z - 0.058);
      // Iconic tall Le Mans 787B telescopic intake trumpets (orange & green motorsport accent rings!)
      add(new THREE.CylinderGeometry(0.034, 0.026, 0.25, 12), p.chrome, -0.05, 0.26, z, 0, 0, 0.18);
      add(new THREE.TorusGeometry(0.036, 0.011, 8, 14), i % 2 === 0 ? p.orange : p.green, -0.07, 0.37, z, Math.PI / 2, 0, 0.18);
      // Side peripheral exhaust runner
      add(new THREE.CylinderGeometry(0.024, 0.024, 0.18, 8), p.bronze, 0.20, -0.02, z, 0, 0, Math.PI / 2);
    }
    add(new THREE.BoxGeometry(0.31, 0.25, 0.032), p.darkSteel, 0, 0, 0.305);
    addPulleys(0.34);
    return root;
  }

  if (swap === 'i6_forged') {
    // 3.2L Forged Inline-6 Turbo: long upright straight-6 + blue twin-cam cover + big side snail turbo!
    add(new THREE.BoxGeometry(0.24, 0.32, 0.76), p.alum, 0, 0, 0);
    add(new THREE.BoxGeometry(0.22, 0.11, 0.72), p.darkSteel, 0, -0.20, 0);
    // Tall forged blue twin-cam valve cover
    add(new THREE.BoxGeometry(0.22, 0.11, 0.74), p.valveBlue, 0, 0.22, 0);
    add(new THREE.BoxGeometry(0.07, 0.03, 0.70), p.chrome, 0, 0.285, 0);
    // 6 individual intake runners + brushed aluminum intake plenum on right
    for (let i = 0; i < 6; i++) {
      const z = -0.28 + i * 0.112;
      add(new THREE.CylinderGeometry(0.022, 0.022, 0.16, 8), p.alum, -0.17, 0.14, z, 0, 0, Math.PI / 2 - 0.35);
      add(new THREE.CylinderGeometry(0.022, 0.022, 0.15, 8), p.bronze, 0.17, 0.08, z, 0, 0, Math.PI / 2 + 0.22);
    }
    add(new THREE.CylinderGeometry(0.062, 0.062, 0.68, 12), p.midSteel, -0.24, 0.18, 0, Math.PI / 2, 0, 0);
    // Big single GTX snail turbo on exhaust side + polished intercooler charge pipe
    addTurbo(0.27, 0.14, 0.08, 1.35);
    add(new THREE.CylinderGeometry(0.030, 0.030, 0.36, 10), p.chrome, 0.14, 0.26, 0.22, 0, 0, 1.15);
    addPulleys(0.40);
    return root;
  }

  if (swap === 'flat6_na' || swap === 'flat8_na') {
    // 180° Boxer Flat-6 / Motorsport Flat-8: wide ultra-low horizontal opposed cylinder banks!
    const is8 = swap === 'flat8_na';
    const len = is8 ? 0.68 : 0.54;
    const cylPerSide = is8 ? 4 : 3;
    add(new THREE.BoxGeometry(0.32, 0.20, len), p.alum, 0, -0.02, 0);
    add(new THREE.BoxGeometry(0.26, 0.07, len - 0.04), p.darkSteel, 0, -0.14, 0);
    for (const s of [-1, 1] as const) {
      // Horizontal opposed cylinder heads sticking wide left/right
      add(new THREE.BoxGeometry(0.24, 0.18, len - 0.02), p.alum, s * 0.26, -0.02, 0);
      add(new THREE.BoxGeometry(0.055, 0.16, len - 0.04), is8 ? p.valveGold : p.valveRed, s * 0.395, -0.02, 0);
      for (let i = 0; i < cylPerSide; i++) {
        const z = -((cylPerSide - 1) * 0.5) * 0.145 + i * 0.145;
        // Vertical ITB velocity stacks (Flat-8 motorsport) or swept intake runners (Flat-6)
        if (is8) {
          add(new THREE.CylinderGeometry(0.028, 0.022, 0.19, 10), p.valveGold, s * 0.16, 0.18, z);
          add(new THREE.TorusGeometry(0.030, 0.008, 8, 12), p.chrome, s * 0.16, 0.275, z, Math.PI / 2, 0, 0);
        } else {
          add(new THREE.CylinderGeometry(0.022, 0.022, 0.17, 8), p.midSteel, s * 0.18, 0.12, z, 0, 0, s * 0.65);
        }
        // Bottom equal-length headers
        add(new THREE.CylinderGeometry(0.020, 0.020, 0.16, 8), p.bronze, s * 0.24, -0.14, z, 0, 0, s * 0.3);
      }
    }
    if (!is8) {
      // Carbon central dual-plenum airbox for Flat-6
      add(new THREE.BoxGeometry(0.32, 0.10, len * 0.78), p.carbon, 0, 0.17, 0);
      add(new THREE.BoxGeometry(0.08, 0.02, len * 0.65), p.valveGold, 0, 0.225, 0);
    }
    addPulleys(len * 0.5 + 0.03);
    return root;
  }

  if (swap === 'v8_supercharged') {
    // 6.2L Supercharged V8: big V8 crowned by a towering ribbed helical blower + chrome snout + top scoop!
    add(new THREE.BoxGeometry(0.42, 0.30, 0.60), p.darkSteel, 0, -0.02, 0);
    add(new THREE.BoxGeometry(0.32, 0.12, 0.54), p.darkSteel, 0, -0.21, 0);
    for (const s of [-1, 1] as const) {
      add(new THREE.BoxGeometry(0.18, 0.15, 0.58), p.alum, s * 0.22, 0.13, 0, 0, 0, -s * 0.62);
      add(new THREE.BoxGeometry(0.16, 0.06, 0.56), p.valveRed, s * 0.27, 0.21, 0, 0, 0, -s * 0.62);
      for (let i = 0; i < 4; i++) {
        add(new THREE.CylinderGeometry(0.022, 0.022, 0.16, 8), p.midSteel, s * 0.34, 0.08, -0.21 + i * 0.14, 0, 0, Math.PI / 2);
      }
    }
    // Giant helical supercharger housing + cooling ribs + chrome front drive snout & pulley
    add(new THREE.BoxGeometry(0.28, 0.18, 0.50), p.alum, 0, 0.28, -0.02);
    for (let r = -2; r <= 2; r++) {
      add(new THREE.BoxGeometry(0.30, 0.015, 0.48), p.chrome, 0, 0.24 + r * 0.03, -0.02);
    }
    add(new THREE.CylinderGeometry(0.048, 0.058, 0.26, 12), p.chrome, 0, 0.28, 0.30, Math.PI / 2, 0, 0);
    add(new THREE.CylinderGeometry(0.056, 0.056, 0.035, 14), p.valveRed, 0, 0.28, 0.43, Math.PI / 2, 0, 0);
    // Aggressive top intake scoop / butterfly throttle body
    add(new THREE.BoxGeometry(0.22, 0.09, 0.34), p.carbon, 0, 0.41, 0.04);
    add(new THREE.BoxGeometry(0.18, 0.05, 0.03), p.valveRed, 0, 0.41, 0.22);
    addPulleys(0.34);
    return root;
  }

  if (swap === 'v8_twin_turbo') {
    // 4.4L Hot-V Twin-Turbo V8: carbon valve covers + twin top-mounted turbos right inside the V valley!
    add(new THREE.BoxGeometry(0.42, 0.30, 0.58), p.alum, 0, -0.02, 0);
    add(new THREE.BoxGeometry(0.32, 0.12, 0.52), p.darkSteel, 0, -0.21, 0);
    for (const s of [-1, 1] as const) {
      add(new THREE.BoxGeometry(0.18, 0.15, 0.56), p.alum, s * 0.22, 0.14, 0, 0, 0, -s * 0.65);
      add(new THREE.BoxGeometry(0.16, 0.06, 0.54), p.carbon, s * 0.27, 0.22, 0, 0, 0, -s * 0.65);
      add(new THREE.BoxGeometry(0.04, 0.02, 0.48), p.valveBlue, s * 0.28, 0.25, 0, 0, 0, -s * 0.65);
      // Hot-V twin turbos sitting visibly on top inside the V!
      addTurbo(s * 0.10, 0.30, 0.06, 1.08);
      add(new THREE.CylinderGeometry(0.026, 0.026, 0.32, 8), p.bronze, s * 0.11, 0.27, -0.14, Math.PI / 2, 0, 0);
    }
    add(new THREE.BoxGeometry(0.24, 0.07, 0.16), p.chrome, 0, 0.32, 0.22);
    addPulleys(0.32);
    return root;
  }

  if (swap === 'v12_na' || swap === 'v10_screamer') {
    // 6.5L NA 65° V12 (12 gold trumpets + scarlet heads) OR 5.2L V10 Screamer (10 titanium trumpets + gold heads)
    const is12 = swap === 'v12_na';
    const perBank = is12 ? 6 : 5;
    const len = is12 ? 0.80 : 0.70;
    const spacing = (len - 0.14) / (perBank - 1);
    const vAngle = is12 ? 0.46 : 0.52;
    add(new THREE.BoxGeometry(0.38, 0.30, len), p.alum, 0, -0.02, 0);
    add(new THREE.BoxGeometry(0.30, 0.11, len - 0.04), p.darkSteel, 0, -0.20, 0);
    for (const s of [-1, 1] as const) {
      add(new THREE.BoxGeometry(0.16, 0.15, len - 0.02), p.alum, s * 0.20, 0.15, 0, 0, 0, -s * vAngle);
      add(new THREE.BoxGeometry(0.15, 0.065, len - 0.04), is12 ? p.valveRed : p.valveGold, s * 0.24, 0.23, 0, 0, 0, -s * vAngle);
      // Dual carbon intake plenums flanking the trumpets
      add(new THREE.BoxGeometry(0.075, 0.08, len - 0.10), p.carbon, s * 0.14, 0.31, 0);
      for (let i = 0; i < perBank; i++) {
        const z = -((perBank - 1) * 0.5) * spacing + i * spacing;
        // 12 (V12) or 10 (V10) dramatic open F1 velocity trumpet stacks!
        add(new THREE.CylinderGeometry(0.026, 0.019, 0.18, 10), is12 ? p.valveGold : p.chrome, s * 0.065, 0.29, z, 0, 0, -s * 0.16);
        add(new THREE.TorusGeometry(0.027, 0.007, 8, 12), is12 ? p.valveGold : p.chrome, s * 0.078, 0.38, z, Math.PI / 2, 0, 0);
        // Tubular F1 spaghetti headers
        add(new THREE.CylinderGeometry(0.018, 0.018, 0.18, 8), p.chrome, s * 0.32, 0.10, z, 0, 0, Math.PI / 2);
      }
    }
    addPulleys(len * 0.5 + 0.03);
    return root;
  }

  if (swap === 'v6_tt') {
    // 3.5L Twin-Turbo V6: compact 60° V6 with red intake strips + twin side turbos
    add(new THREE.BoxGeometry(0.38, 0.28, 0.46), p.alum, 0, -0.02, 0);
    add(new THREE.BoxGeometry(0.30, 0.11, 0.42), p.darkSteel, 0, -0.20, 0);
    for (const s of [-1, 1] as const) {
      add(new THREE.BoxGeometry(0.16, 0.14, 0.44), p.alum, s * 0.19, 0.13, 0, 0, 0, -s * 0.48);
      add(new THREE.BoxGeometry(0.15, 0.055, 0.42), p.darkSteel, s * 0.23, 0.21, 0, 0, 0, -s * 0.48);
      add(new THREE.BoxGeometry(0.04, 0.02, 0.36), p.valveRed, s * 0.24, 0.24, 0, 0, 0, -s * 0.48);
      addTurbo(s * 0.32, 0.07, 0.02, 0.96);
    }
    add(new THREE.BoxGeometry(0.24, 0.09, 0.36), p.carbon, 0, 0.28, 0);
    addPulleys(0.26);
    return root;
  }

  if (swap === 'v8_flatplane') {
    // 4.5L Flat-Plane V8: signature wrinkle-red dual plenums + gleaming stainless headers!
    add(new THREE.BoxGeometry(0.42, 0.30, 0.58), p.alum, 0, -0.02, 0);
    add(new THREE.BoxGeometry(0.32, 0.11, 0.52), p.darkSteel, 0, -0.20, 0);
    for (const s of [-1, 1] as const) {
      add(new THREE.BoxGeometry(0.18, 0.15, 0.56), p.alum, s * 0.22, 0.14, 0, 0, 0, -s * 0.60);
      add(new THREE.BoxGeometry(0.17, 0.07, 0.54), p.valveRed, s * 0.26, 0.23, 0, 0, 0, -s * 0.60);
      // Iconic twin wrinkle-red intake plenums with chrome bridges
      add(new THREE.BoxGeometry(0.11, 0.085, 0.48), p.valveRed, s * 0.10, 0.32, 0);
      for (let i = 0; i < 4; i++) {
        const z = -0.21 + i * 0.14;
        add(new THREE.CylinderGeometry(0.020, 0.020, 0.18, 8), p.chrome, s * 0.34, 0.10, z, 0, 0, Math.PI / 2);
      }
    }
    add(new THREE.BoxGeometry(0.18, 0.025, 0.42), p.chrome, 0, 0.33, 0);
    addPulleys(0.32);
    return root;
  }

  // 'stock': Clean OEM factory powertrain block with matte dark acoustic engine cover & silver trim
  add(new THREE.BoxGeometry(0.40, 0.30, 0.54), p.alum, 0, -0.02, 0);
  add(new THREE.BoxGeometry(0.30, 0.11, 0.48), p.darkSteel, 0, -0.20, 0);
  for (const s of [-1, 1] as const) {
    add(new THREE.BoxGeometry(0.16, 0.14, 0.50), p.alum, s * 0.20, 0.13, 0, 0, 0, -s * 0.52);
    for (let k = -1; k <= 1; k++) {
      add(new THREE.CylinderGeometry(0.020, 0.020, 0.15, 8), p.midSteel, s * 0.31, 0.09, k * 0.15, 0, 0, Math.PI / 2);
    }
  }
  add(new THREE.BoxGeometry(0.34, 0.075, 0.46), p.darkSteel, 0, 0.24, 0);
  add(new THREE.BoxGeometry(0.14, 0.02, 0.38), p.chrome, 0, 0.285, 0);
  addPulleys(0.30);
  return root;
}

export class GarageWorkshop {
  readonly group = new THREE.Group();

  /** Current vertical lift height applied to the hero car holder (0 .. LIFT_MAX_M metres). */
  liftHeight = 0;
  /** Current hood opening fraction (0 = shut .. 1 = ~45° open) driven by swap choreography or crane inspection. */
  hoodOpen = 0;
  /** True when the 2-post hydraulic lift is commanded UP (manual or active service/repair cycle). */
  liftOn = false;
  /** True when the mobile engine crane is rolled to the engine bay (manual or active swap choreography). */
  craneOn = false;
  /** Current engine architecture displayed on the crane / bay. */
  currentSwap: SwapId = 'stock';
  /** Current phase of the choreographed engine swap animation. */
  swapStage: SwapStage = 'idle';
  /** Optional callback fired the exact moment the new engine seats inside the bay (for engine fire-up rev!). */
  onSwapSeated: ((newSwap: SwapId) => void) | null = null;

  private liftProgress = 0;   // 0 (lowered/stowed) .. 1 (arms swung in + car raised)
  private craneProgress = 0;  // 0 (parked side bay) .. 1 (aligned over front engine bay)
  private boomPitch = -0.34;
  private serviceTimer = 0;
  private serviceAutoLower = false;

  // Dynamic engine bay alignment (updated per car from CarCustom.getEngineBayPose())
  private bayWorldY = 0.62;
  private bayWorldZ = 1.40;
  private craneBayPos = new THREE.Vector3(0, 0, 3.34);

  // 7-stage choreographed engine swap sequence state
  private swapSeq: {
    active: boolean;
    t: number;
    fromSwap: SwapId;
    toSwap: SwapId;
    seatedFired: boolean;
  } = { active: false, t: 0, fromSwap: 'stock', toSwap: 'stock', seatedFired: false };

  private carriages: THREE.Group[] = [];
  private arms: { pivot: THREE.Group; stowedYaw: number; deployedYaw: number }[] = [];
  private liftLed: THREE.MeshBasicMaterial;
  private craneRoot = new THREE.Group();
  private craneBoomPivot = new THREE.Group();
  private craneHookPivot = new THREE.Group();
  private craneEngineSlot = new THREE.Group();
  private bayEngineSlot = new THREE.Group();
  private cranePiston!: THREE.Mesh;
  private underGlowLight: THREE.PointLight;
  private palette: EnginePalette;
  private engineCache = new Map<SwapId, { hook: THREE.Group; bay: THREE.Group }>();
  private activeHookSwap: SwapId | null = null;
  private activeBaySwap: SwapId | null = null;
  private disposables: { dispose(): void }[] = [];

  constructor() {
    this.group.name = 'garage_workshop';

    const redSteel = this.mat(new THREE.MeshStandardMaterial({ color: 0xb51d24, metalness: 0.45, roughness: 0.36 }));
    const darkSteel = this.mat(new THREE.MeshStandardMaterial({ color: 0x1c2129, metalness: 0.72, roughness: 0.42 }));
    const midSteel = this.mat(new THREE.MeshStandardMaterial({ color: 0x3b424d, metalness: 0.78, roughness: 0.34 }));
    const chrome = this.mat(new THREE.MeshStandardMaterial({ color: 0xd9e0e8, metalness: 0.96, roughness: 0.14 }));
    const yellow = this.mat(new THREE.MeshStandardMaterial({ color: 0xe6b422, metalness: 0.25, roughness: 0.48 }));
    const rubber = this.mat(new THREE.MeshStandardMaterial({ color: 0x121418, metalness: 0.08, roughness: 0.88 }));
    const alum = this.mat(new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.85, roughness: 0.32 }));
    const valveRed = this.mat(new THREE.MeshStandardMaterial({ color: 0xd92632, metalness: 0.48, roughness: 0.30 }));
    const valveBlue = this.mat(new THREE.MeshStandardMaterial({ color: 0x1d68e8, metalness: 0.56, roughness: 0.26 }));
    const valveGold = this.mat(new THREE.MeshStandardMaterial({ color: 0xd4a938, metalness: 0.82, roughness: 0.24 }));
    const carbon = this.mat(new THREE.MeshStandardMaterial({ color: 0x171a20, metalness: 0.32, roughness: 0.36 }));
    const bronze = this.mat(new THREE.MeshStandardMaterial({ color: 0x996d42, metalness: 0.82, roughness: 0.34 }));
    const orange = this.mat(new THREE.MeshStandardMaterial({ color: 0xff5a1f, metalness: 0.35, roughness: 0.34 }));
    const green = this.mat(new THREE.MeshStandardMaterial({ color: 0x18a350, metalness: 0.35, roughness: 0.36 }));
    const tankWhite = this.mat(new THREE.MeshStandardMaterial({ color: 0xdce2ea, metalness: 0.05, roughness: 0.38 }));
    this.liftLed = this.mat(new THREE.MeshBasicMaterial({ color: 0x22e58a }));

    this.palette = { alum, darkSteel, midSteel, chrome, valveRed, valveBlue, valveGold, carbon, bronze, orange, green };

    // ---- 1. Asymmetric 2-Post Hydraulic Car Lift ----------------------------------------------------------------
    const liftGroup = new THREE.Group();
    liftGroup.name = 'garage_2post_lift';

    for (const side of [-1, 1] as const) {
      const px = side * POST_X;
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.56, 0.04, 0.64), darkSteel, px, 0.02, POST_Z);
      for (const bx of [-0.21, 0.21]) {
        for (const bz of [-0.25, 0.25]) {
          this.addMesh(liftGroup, new THREE.CylinderGeometry(0.018, 0.018, 0.055, 8), chrome, px + bx, 0.032, POST_Z + bz);
        }
      }
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.20, POST_H, 0.26), redSteel, px, POST_H / 2, POST_Z);
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.05, POST_H - 0.1, 0.30), darkSteel, px + side * 0.11, POST_H / 2, POST_Z);
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.035, 0.72, 0.18), rubber, px - side * 0.11, 1.02, POST_Z);
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.22, 0.10, 0.28), yellow, px, 0.10, POST_Z);
      this.addMesh(liftGroup, new THREE.CylinderGeometry(0.032, 0.032, POST_H - 0.3, 12), chrome, px - side * 0.04, POST_H / 2, POST_Z);

      const carGroup = new THREE.Group();
      carGroup.position.set(px - side * 0.12, 0.08, POST_Z);
      this.addMesh(carGroup, new THREE.BoxGeometry(0.14, 0.56, 0.34), darkSteel, 0, 0.26, 0);
      this.addMesh(carGroup, new THREE.BoxGeometry(0.18, 0.06, 0.36), yellow, 0, 0.54, 0);

      for (const end of [-1, 1] as const) {
        const pivot = new THREE.Group();
        pivot.position.set(-side * 0.05, 0.06, end * 0.12);
        const armLen = 1.62;
        this.addMesh(pivot, new THREE.BoxGeometry(armLen * 0.62, 0.075, 0.095), redSteel, -side * (armLen * 0.31), 0, 0);
        this.addMesh(pivot, new THREE.BoxGeometry(armLen * 0.50, 0.06, 0.072), midSteel, -side * (armLen * 0.72), 0, 0);
        this.addMesh(pivot, new THREE.CylinderGeometry(0.03, 0.03, 0.07, 10), chrome, -side * (armLen - 0.05), 0.05, 0);
        this.addMesh(pivot, new THREE.BoxGeometry(0.16, 0.035, 0.14), rubber, -side * (armLen - 0.05), 0.095, 0);
        carGroup.add(pivot);

        const stowedYaw = side * end * -1.42;
        const deployedYaw = side * end * -0.58;
        pivot.rotation.y = stowedYaw;
        this.arms.push({ pivot, stowedYaw, deployedYaw });
      }
      liftGroup.add(carGroup);
      this.carriages.push(carGroup);
    }

    const span = POST_X * 2 + 0.24;
    this.addMesh(liftGroup, new THREE.BoxGeometry(span, 0.16, 0.24), redSteel, 0, POST_H - 0.04, POST_Z);
    this.addMesh(liftGroup, new THREE.BoxGeometry(span - 0.6, 0.045, 0.045), yellow, 0, POST_H - 0.22, POST_Z);
    for (const s of [-1, 1]) {
      this.addMesh(liftGroup, new THREE.CylinderGeometry(0.01, 0.01, 0.16, 6), chrome, s * (POST_X - 0.45), POST_H - 0.13, POST_Z);
    }

    const ppX = POST_X + 0.24;
    this.addMesh(liftGroup, new THREE.BoxGeometry(0.24, 0.34, 0.24), darkSteel, ppX, 1.48, POST_Z + 0.12);
    this.addMesh(liftGroup, new THREE.CylinderGeometry(0.095, 0.095, 0.36, 14), midSteel, ppX, 1.82, POST_Z + 0.12);
    this.addMesh(liftGroup, new THREE.CylinderGeometry(0.10, 0.10, 0.42, 14), tankWhite, ppX, 1.12, POST_Z + 0.12);
    this.addMesh(liftGroup, new THREE.BoxGeometry(0.03, 0.05, 0.05), this.liftLed, ppX + 0.125, 1.54, POST_Z + 0.16);

    this.underGlowLight = new THREE.PointLight(0xffd6a0, 0, 5.5, 1.6);
    this.underGlowLight.position.set(0, 0.42, 0.15);
    liftGroup.add(this.underGlowLight);
    this.group.add(liftGroup);

    // Secondary CC-BY 4.0 photorealistic hydraulic 2-post car lift in the side service bay (Henry Vu)
    void loadGLTF(pubUrl('/assets/kit/models/sketchfab_garage_lift/model.glb'))
      .then((gltf) => {
        const lift = gltf.scene;
        lift.name = 'garage_ccby_hydraulic_lift';
        lift.updateMatrixWorld(true);
        const bb = new THREE.Box3().setFromObject(lift);
        const sz = new THREE.Vector3();
        const ctr = new THREE.Vector3();
        bb.getSize(sz);
        bb.getCenter(ctr);
        const sc = sz.y > 0.1 ? 2.85 / sz.y : 1;
        lift.scale.setScalar(sc);
        lift.position.set(-5.6 - ctr.x * sc, -bb.min.y * sc, -3.4 - ctr.z * sc);
        lift.rotation.y = Math.PI * 0.5;
        lift.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; }
        });
        this.group.add(lift);
      })
      .catch(() => {});

    // ---- 2. Mobile 2-Ton Hydraulic Shop Engine Hoist / Crane ("Cherry Picker") ----------------------------------
    this.craneRoot.name = 'garage_engine_crane';
    for (const s of [-1, 1] as const) {
      const leg = this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.08, 0.08, 1.72), redSteel, s * 0.44, 0.11, 0.56);
      leg.rotation.y = s * 0.09;
      for (const cz of [-0.22, 1.32]) {
        const cx = s * (cz > 0 ? 0.52 : 0.38);
        this.addMesh(this.craneRoot, new THREE.CylinderGeometry(0.052, 0.052, 0.04, 12).rotateZ(Math.PI / 2), rubber, cx, 0.052, cz);
        this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.06, 0.05, 0.06), darkSteel, cx, 0.09, cz);
      }
    }
    this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.84, 0.09, 0.10), darkSteel, 0, 0.12, -0.22);
    this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.11, 1.56, 0.11), redSteel, 0, 0.88, -0.22);
    for (const s of [-1, 1] as const) {
      const strut = this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.05, 0.88, 0.05), darkSteel, s * 0.22, 0.52, -0.22);
      strut.rotation.z = s * 0.44;
      this.addMesh(this.craneRoot, new THREE.CylinderGeometry(0.016, 0.016, 0.26, 8).rotateX(Math.PI / 2), rubber, s * 0.18, 1.15, -0.36);
    }

    const ramBody = this.addMesh(this.craneRoot, new THREE.CylinderGeometry(0.048, 0.052, 0.88, 12), redSteel, 0, 1.02, 0.14);
    ramBody.rotation.x = 0.62;
    this.cranePiston = this.addMesh(this.craneRoot, new THREE.CylinderGeometry(0.025, 0.025, 0.72, 10), chrome, 0, 1.38, 0.39);
    this.cranePiston.rotation.x = 0.62;

    this.craneBoomPivot.position.set(0, 1.62, -0.22);
    this.addMesh(this.craneBoomPivot, new THREE.BoxGeometry(0.10, 0.11, 1.48), redSteel, 0, 0, 0.68);
    this.addMesh(this.craneBoomPivot, new THREE.BoxGeometry(0.075, 0.085, 0.82), darkSteel, 0, 0, 1.56);
    this.addMesh(this.craneBoomPivot, new THREE.BoxGeometry(0.12, 0.12, 0.06), yellow, 0, 0, 1.96);

    // Gravity-vertical hook & load-leveler chain hanging from boom tip (boom reach = 1.94 m from mast)
    this.craneHookPivot.position.set(0, -0.05, 1.94);
    this.addMesh(this.craneHookPivot, new THREE.CylinderGeometry(0.014, 0.014, 0.36, 8), chrome, 0, -0.18, 0);
    this.addMesh(this.craneHookPivot, new THREE.BoxGeometry(0.46, 0.04, 0.04), yellow, 0, -0.38, 0);
    for (const s of [-1, 1] as const) {
      const ch = this.addMesh(this.craneHookPivot, new THREE.CylinderGeometry(0.008, 0.008, 0.26, 6), chrome, s * 0.19, -0.50, 0);
      ch.rotation.z = s * 0.14;
    }

    // Dynamic engine slots: one hanging on the crane hook, one seated inside the car's open engine bay
    this.craneEngineSlot.position.set(0, -0.76, 0);
    this.craneHookPivot.add(this.craneEngineSlot);
    this.craneBoomPivot.add(this.craneHookPivot);
    this.craneRoot.add(this.craneBoomPivot);
    this.group.add(this.craneRoot);

    this.bayEngineSlot.name = 'garage_bay_engine_slot';
    this.bayEngineSlot.position.set(0, this.bayWorldY, this.bayWorldZ);
    this.bayEngineSlot.visible = false;
    this.group.add(this.bayEngineSlot);

    this.setHookEngine('stock');
    this.applyPoses();
  }

  private mat<T extends THREE.Material>(m: T): T {
    this.disposables.push(m);
    return m;
  }

  private trackGeo = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
    this.disposables.push(g);
    return g;
  };

  private addMesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
    this.disposables.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  }

  private ensureEngineModels(swap: SwapId): { hook: THREE.Group; bay: THREE.Group } {
    let pair = this.engineCache.get(swap);
    if (!pair) {
      const hook = buildEngineAssembly(swap, this.palette, this.trackGeo);
      const bay = buildEngineAssembly(swap, this.palette, this.trackGeo);
      hook.visible = false;
      bay.visible = false;
      this.craneEngineSlot.add(hook);
      this.bayEngineSlot.add(bay);
      pair = { hook, bay };
      this.engineCache.set(swap, pair);
    }
    return pair;
  }

  private setHookEngine(swap: SwapId | null) {
    if (this.activeHookSwap === swap) return;
    if (this.activeHookSwap) {
      const prev = this.engineCache.get(this.activeHookSwap);
      if (prev) prev.hook.visible = false;
    }
    this.activeHookSwap = swap;
    if (swap) {
      const next = this.ensureEngineModels(swap);
      next.hook.visible = true;
    }
  }

  private setBayEngine(swap: SwapId | null) {
    if (this.activeBaySwap === swap) return;
    if (this.activeBaySwap) {
      const prev = this.engineCache.get(this.activeBaySwap);
      if (prev) prev.bay.visible = false;
    }
    this.activeBaySwap = swap;
    if (swap) {
      const next = this.ensureEngineModels(swap);
      next.bay.visible = true;
    }
    this.bayEngineSlot.visible = swap !== null;
  }

  /** Align crane target & bay engine slot with the currently loaded hero car's exact front engine bay. */
  setEngineBay(worldY: number, worldZ: number) {
    this.bayWorldY = Math.max(0.42, Math.min(1.10, worldY));
    this.bayWorldZ = Math.max(0.65, Math.min(2.15, worldZ));
    // Boom tip sits at local z = +1.72 m ahead of crane origin (mast at -0.22 + boom 1.94), rotated PI -> -1.72 m world Z
    this.craneBayPos.set(0, 0, this.bayWorldZ + 1.72);
    this.bayEngineSlot.position.set(0, this.bayWorldY, this.bayWorldZ);
  }

  /** Sync the engine architecture displayed on the crane when idle or switching cars. */
  setDisplayEngine(swap: SwapId) {
    this.currentSwap = swap;
    if (!this.swapSeq.active) {
      this.setHookEngine(swap);
      this.setBayEngine(this.craneOn ? swap : null);
    }
  }

  /** Toggle or set the 2-post hydraulic car lift manually. */
  setLift(on: boolean) {
    this.liftOn = on;
    this.serviceTimer = 0;
    this.serviceAutoLower = false;
    if (on) {
      this.swapSeq.active = false;
      this.swapStage = 'idle';
      this.craneOn = false;
      this.setBayEngine(null);
    }
  }

  /** Toggle or set the mobile engine hoist crane position (parked vs inspecting front engine bay). */
  setCrane(on: boolean) {
    this.swapSeq.active = false;
    this.swapStage = 'idle';
    this.craneOn = on;
    if (on) {
      this.setLift(false);
      this.setHookEngine(this.currentSwap);
      this.setBayEngine(this.currentSwap);
    } else {
      this.setHookEngine(this.currentSwap);
      this.setBayEngine(null);
    }
  }

  /** Trigger a smooth hydraulic lift cycle for damage repair, oil change, or scheduled service. */
  triggerServiceCycle(keepRaised = false) {
    this.swapSeq.active = false;
    this.swapStage = 'idle';
    this.craneOn = false;
    this.setBayEngine(null);
    this.liftOn = true;
    this.serviceTimer = keepRaised ? 0 : 4.2;
    this.serviceAutoLower = !keepRaised;
  }

  /**
   * Launch the full 7-stage choreographed engine swap:
   * 1) Open hood & roll empty crane in
   * 2) Lower empty hook onto old engine
   * 3) Pull old engine UP & OUT of bay
   * 4) Roll old engine to side bay & switch to new engine block
   * 5) Roll new engine over the open bay
   * 6) Lower new engine into bay & fire it up
   * 7) Retract crane & close hood shut
   */
  triggerEngineSwap(fromSwap: SwapId = this.currentSwap, toSwap: SwapId = this.currentSwap) {
    this.setLift(false);
    this.currentSwap = toSwap;
    this.craneOn = true;
    this.swapSeq = { active: true, t: 0, fromSwap, toSwap, seatedFired: false };
    this.swapStage = 'open_hood';
    // Start with the OLD engine visibly sitting inside the car's engine bay and an EMPTY crane hook!
    this.setBayEngine(fromSwap);
    this.setHookEngine(null);
  }

  /** Smoothly advance hydraulic lift, swing arms, hood hinge, and rolling engine crane animations. */
  update(dt: number) {
    const step = Math.min(0.05, Math.max(0, dt));
    if (this.serviceTimer > 0) {
      this.serviceTimer -= step;
      if (this.serviceTimer <= 0 && this.serviceAutoLower) {
        this.serviceTimer = 0;
        this.serviceAutoLower = false;
        this.liftOn = false;
      }
    }

    const liftTarget = this.liftOn ? 1 : 0;
    const liftRate = this.liftOn ? 0.65 : 0.75;
    if (this.liftProgress < liftTarget) this.liftProgress = Math.min(liftTarget, this.liftProgress + step * liftRate);
    else if (this.liftProgress > liftTarget) this.liftProgress = Math.max(liftTarget, this.liftProgress - step * liftRate);

    const smooth = (t: number) => {
      const c = Math.max(0, Math.min(1, t));
      return c * c * (3 - 2 * c);
    };

    if (this.swapSeq.active) {
      const seq = this.swapSeq;
      seq.t += step;
      const t = seq.t;
      // 7-stage realistic engine swap choreography (total 8.4 s)
      if (t < 1.2) {
        // Stage 1: Open hood & roll EMPTY crane into front bay
        this.swapStage = 'open_hood';
        const u = smooth(t / 1.2);
        this.hoodOpen = u;
        this.craneProgress = u;
        this.boomPitch = -0.36;
        this.setBayEngine(seq.fromSwap);
        this.setHookEngine(null);
      } else if (t < 2.0) {
        // Stage 2: Lower empty hook & load leveler into bay to attach to old engine
        this.swapStage = 'attach_old';
        const u = smooth((t - 1.2) / 0.8);
        this.hoodOpen = 1;
        this.craneProgress = 1;
        this.boomPitch = -0.36 + u * 0.42; // dips to +0.06 right over bay engine
        this.setBayEngine(seq.fromSwap);
        this.setHookEngine(null);
      } else if (t < 3.3) {
        // Stage 3: Pull OLD engine straight UP & OUT of the engine bay!
        this.swapStage = 'pull_old';
        const u = smooth((t - 2.0) / 1.3);
        this.hoodOpen = 1;
        this.craneProgress = 1;
        this.boomPitch = 0.06 - u * 0.50; // hoists high to -0.44
        this.setBayEngine(null);
        this.setHookEngine(seq.fromSwap);
      } else if (t < 4.5) {
        // Stage 4: Roll old engine back to workshop bay & swap hook to the NEW engine architecture!
        this.swapStage = 'swap_at_stand';
        const u = smooth((t - 3.3) / 0.95);
        this.hoodOpen = 1;
        this.craneProgress = 1 - u;
        this.boomPitch = -0.44 + smooth((t - 3.3) / 1.2) * 0.08;
        this.setBayEngine(null);
        this.setHookEngine(t >= 4.2 ? seq.toSwap : seq.fromSwap);
      } else if (t < 5.6) {
        // Stage 5: Roll NEW engine into position high above the empty engine bay!
        this.swapStage = 'bring_new';
        const u = smooth((t - 4.5) / 1.1);
        this.hoodOpen = 1;
        this.craneProgress = u;
        this.boomPitch = -0.44;
        this.setBayEngine(null);
        this.setHookEngine(seq.toSwap);
      } else if (t < 6.8) {
        // Stage 6: Lower NEW engine cleanly into the empty bay & seat it on mounts!
        this.swapStage = 'drop_new';
        const u = smooth((t - 5.6) / 1.2);
        this.hoodOpen = 1;
        this.craneProgress = 1;
        this.boomPitch = -0.44 + u * 0.50; // lowers smoothly to +0.06
        if (t >= 6.72) {
          this.setHookEngine(null);
          this.setBayEngine(seq.toSwap);
          if (!seq.seatedFired) {
            seq.seatedFired = true;
            this.onSwapSeated?.(seq.toSwap);
          }
        } else {
          this.setHookEngine(seq.toSwap);
          this.setBayEngine(null);
        }
      } else if (t < 8.4) {
        // Stage 7: Lift empty hook clear, roll crane back to side bay, and close hood shut!
        this.swapStage = 'close_hood';
        const liftClear = smooth((t - 6.8) / 0.5);
        const rollOut = smooth((t - 7.1) / 1.0);
        const shutHood = smooth((t - 7.55) / 0.85);
        this.boomPitch = 0.06 - liftClear * 0.40;
        this.craneProgress = 1 - rollOut;
        this.hoodOpen = 1 - shutHood;
        this.setHookEngine(null);
        this.setBayEngine(this.hoodOpen > 0.05 ? seq.toSwap : null);
      } else {
        // Sequence complete: crane parked cleanly displaying the installed engine architecture, hood shut!
        seq.active = false;
        this.swapStage = 'idle';
        this.craneOn = false;
        this.craneProgress = 0;
        this.hoodOpen = 0;
        this.boomPitch = -0.34;
        this.setBayEngine(null);
        this.setHookEngine(seq.toSwap);
      }
    } else {
      // Manual crane toggle mode (inspect engine bay with hood open & matching engine block on hoist)
      const craneTarget = this.craneOn ? 1 : 0;
      const craneRate = 1.05;
      if (this.craneProgress < craneTarget) this.craneProgress = Math.min(craneTarget, this.craneProgress + step * craneRate);
      else if (this.craneProgress > craneTarget) this.craneProgress = Math.max(craneTarget, this.craneProgress - step * craneRate);
      const hoodTarget = this.craneOn ? 0.92 : 0;
      this.hoodOpen += (hoodTarget - this.hoodOpen) * (1 - Math.exp(-step * 5.0));
      if (Math.abs(this.hoodOpen - hoodTarget) < 0.005) this.hoodOpen = hoodTarget;
      const pitchTarget = this.craneOn ? -0.28 : -0.34;
      this.boomPitch += (pitchTarget - this.boomPitch) * (1 - Math.exp(-step * 4.5));
      this.setBayEngine(this.hoodOpen > 0.04 ? this.currentSwap : null);
      this.setHookEngine(this.currentSwap);
    }

    this.applyPoses();
  }

  private applyPoses() {
    const smooth = (t: number) => t * t * (3 - 2 * t);

    // 1. 2-Post Lift: 0..0.28 swings the 4 arms under the rocker rails; 0.28..1.0 raises carriages + car smoothly
    const armT = smooth(Math.max(0, Math.min(1, this.liftProgress / 0.28)));
    const riseT = smooth(Math.max(0, Math.min(1, (this.liftProgress - 0.28) / 0.72)));
    this.liftHeight = riseT * LIFT_MAX_M;
    const carriageY = 0.08 + this.liftHeight;
    for (const c of this.carriages) c.position.y = carriageY;
    for (const a of this.arms) {
      a.pivot.rotation.y = a.stowedYaw + (a.deployedYaw - a.stowedYaw) * armT;
    }
    this.liftLed.color.setHex(this.liftOn ? (riseT > 0.95 ? 0x19d3ff : 0xffb02e) : 0x22e58a);
    this.underGlowLight.intensity = riseT * 18;
    this.underGlowLight.position.y = Math.max(0.35, this.liftHeight * 0.55);

    // 2. Engine Hoist Crane: rolls smoothly from parked staging spot to exact hero front engine bay
    const ct = smooth(Math.max(0, Math.min(1, this.craneProgress)));
    this.craneRoot.position.lerpVectors(CRANE_PARK_POS, this.craneBayPos, ct);
    this.craneRoot.rotation.y = CRANE_PARK_YAW + (CRANE_BAY_YAW - CRANE_PARK_YAW) * ct;

    this.craneBoomPivot.rotation.x = this.boomPitch;
    // Counter-rotate hook so engine block ALWAYS hangs dead-vertical under gravity
    this.craneHookPivot.rotation.x = -this.boomPitch;
    // Extend/retract hydraulic ram piston in sync with boom pitch
    const ramExt = Math.max(0, Math.min(1.2, (-this.boomPitch + 0.06) / 0.50));
    this.cranePiston.position.set(0, 1.16 + ramExt * 0.26, 0.23 + ramExt * 0.17);
  }

  dispose() {
    this.group.removeFromParent();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    this.engineCache.clear();
  }
}
