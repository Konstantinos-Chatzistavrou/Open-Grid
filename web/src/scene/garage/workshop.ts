// Garage Workshop Equipment:
// 1. Heavy-duty Asymmetric 2-Post Hydraulic Car Lift framing the hero bay (raises the car smoothly for
//    damage repairs, oil changes, scheduled services, or manual undercarriage inspection).
// 2. Rolling 2-Ton Hydraulic Shop Engine Crane ("cherry picker") with extending jib, chrome hydraulic ram,
//    load leveler chain, and a detailed 3D engine block assembly (rolls cleanly into the front bay on Engine Swaps).
import * as THREE from 'three/webgpu';

const LIFT_MAX_M = 1.28;
const POST_X = 2.48;
const POST_Z = -0.22;
const POST_H = 3.78;

const CRANE_PARK_POS = new THREE.Vector3(-3.85, 0, 2.75);
const CRANE_PARK_YAW = 0.62;
const CRANE_BAY_POS = new THREE.Vector3(0, 0, 3.35);
const CRANE_BAY_YAW = Math.PI;

export class GarageWorkshop {
  readonly group = new THREE.Group();

  /** Current vertical lift height applied to the hero car holder (0 .. LIFT_MAX_M metres). */
  liftHeight = 0;
  /** True when the 2-post hydraulic lift is commanded UP (manual or active service/repair cycle). */
  liftOn = false;
  /** True when the mobile engine crane is rolled to the engine bay (manual or Engine Swap tab/action). */
  craneOn = false;

  private liftProgress = 0;   // 0 (lowered/stowed) .. 1 (arms swung in + car raised)
  private craneProgress = 0;  // 0 (parked side bay) .. 1 (rolled over front engine bay)
  private hoistPhase = 0;     // 0 (engine raised) .. 1 (engine lowered toward engine bay during swap)
  private hoistTimer = 0;     // > 0 during active engine swap drop/lift animation
  private serviceTimer = 0;   // > 0 during temporary auto lift cycle (repair/oil/service)
  private serviceAutoLower = false;

  private carriages: THREE.Group[] = [];
  private arms: { pivot: THREE.Group; stowedYaw: number; deployedYaw: number }[] = [];
  private liftLed: THREE.MeshBasicMaterial;
  private craneRoot = new THREE.Group();
  private craneBoomPivot = new THREE.Group();
  private craneHookPivot = new THREE.Group();
  private craneEngine = new THREE.Group();
  private cranePiston!: THREE.Mesh;
  private underGlowLight: THREE.PointLight;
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
    const valveRed = this.mat(new THREE.MeshStandardMaterial({ color: 0xd92632, metalness: 0.52, roughness: 0.28 }));
    const tankWhite = this.mat(new THREE.MeshStandardMaterial({ color: 0xdce2ea, metalness: 0.05, roughness: 0.38 }));
    this.liftLed = this.mat(new THREE.MeshBasicMaterial({ color: 0x22e58a }));

    // ---- 1. Asymmetric 2-Post Hydraulic Car Lift ----------------------------------------------------------------
    const liftGroup = new THREE.Group();
    liftGroup.name = 'garage_2post_lift';

    for (const side of [-1, 1] as const) {
      const px = side * POST_X;
      // Heavy bolted steel baseplate + anchor bolts
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.56, 0.04, 0.64), darkSteel, px, 0.02, POST_Z);
      for (const bx of [-0.21, 0.21]) {
        for (const bz of [-0.25, 0.25]) {
          this.addMesh(liftGroup, new THREE.CylinderGeometry(0.018, 0.018, 0.055, 8), chrome, px + bx, 0.032, POST_Z + bz);
        }
      }
      // Main vertical H-channel column (outer spine + front/rear flanges)
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.20, POST_H, 0.26), redSteel, px, POST_H / 2, POST_Z);
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.05, POST_H - 0.1, 0.30), darkSteel, px + side * 0.11, POST_H / 2, POST_Z);
      // Yellow/black safety door-guard bumper facing the car
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.035, 0.72, 0.18), rubber, px - side * 0.11, 1.02, POST_Z);
      this.addMesh(liftGroup, new THREE.BoxGeometry(0.22, 0.10, 0.28), yellow, px, 0.10, POST_Z);
      // Internal vertical hydraulic cylinder rod visible in the slot
      this.addMesh(liftGroup, new THREE.CylinderGeometry(0.032, 0.032, POST_H - 0.3, 12), chrome, px - side * 0.04, POST_H / 2, POST_Z);

      // Sliding steel carriage + 2 articulated telescoping swing arms with frame pads
      const carGroup = new THREE.Group();
      carGroup.position.set(px - side * 0.12, 0.08, POST_Z);
      this.addMesh(carGroup, new THREE.BoxGeometry(0.14, 0.56, 0.34), darkSteel, 0, 0.26, 0);
      this.addMesh(carGroup, new THREE.BoxGeometry(0.18, 0.06, 0.36), yellow, 0, 0.54, 0);

      for (const end of [-1, 1] as const) {
        const pivot = new THREE.Group();
        pivot.position.set(-side * 0.05, 0.06, end * 0.12);
        // Telescoping outer + inner arm reaching toward rocker pinch welds
        const armLen = 1.62;
        this.addMesh(pivot, new THREE.BoxGeometry(armLen * 0.62, 0.075, 0.095), redSteel, -side * (armLen * 0.31), 0, 0);
        this.addMesh(pivot, new THREE.BoxGeometry(armLen * 0.50, 0.06, 0.072), midSteel, -side * (armLen * 0.72), 0, 0);
        // Screw-up steel pad + rubber frame cradle at tip
        this.addMesh(pivot, new THREE.CylinderGeometry(0.03, 0.03, 0.07, 10), chrome, -side * (armLen - 0.05), 0.05, 0);
        this.addMesh(pivot, new THREE.BoxGeometry(0.16, 0.035, 0.14), rubber, -side * (armLen - 0.05), 0.095, 0);
        carGroup.add(pivot);

        // Stowed: folded neatly along the column/bay perimeter; Deployed: swung cleanly under front/rear rocker rails
        const stowedYaw = side * end * -1.42;
        const deployedYaw = side * end * -0.58;
        pivot.rotation.y = stowedYaw;
        this.arms.push({ pivot, stowedYaw, deployedYaw });
      }
      liftGroup.add(carGroup);
      this.carriages.push(carGroup);
    }

    // Overhead crossbeam equalizer + yellow roof shutoff safety bar
    const span = POST_X * 2 + 0.24;
    this.addMesh(liftGroup, new THREE.BoxGeometry(span, 0.16, 0.24), redSteel, 0, POST_H - 0.04, POST_Z);
    this.addMesh(liftGroup, new THREE.BoxGeometry(span - 0.6, 0.045, 0.045), yellow, 0, POST_H - 0.22, POST_Z);
    for (const s of [-1, 1]) {
      this.addMesh(liftGroup, new THREE.CylinderGeometry(0.01, 0.01, 0.16, 6), chrome, s * (POST_X - 0.45), POST_H - 0.13, POST_Z);
    }

    // Hydraulic power-pack motor + fluid tank + control panel on the right column
    const ppX = POST_X + 0.24;
    this.addMesh(liftGroup, new THREE.BoxGeometry(0.24, 0.34, 0.24), darkSteel, ppX, 1.48, POST_Z + 0.12);
    this.addMesh(liftGroup, new THREE.CylinderGeometry(0.095, 0.095, 0.36, 14), midSteel, ppX, 1.82, POST_Z + 0.12);
    this.addMesh(liftGroup, new THREE.CylinderGeometry(0.10, 0.10, 0.42, 14), tankWhite, ppX, 1.12, POST_Z + 0.12);
    // Status LED on control box
    this.addMesh(liftGroup, new THREE.BoxGeometry(0.03, 0.05, 0.05), this.liftLed, ppX + 0.125, 1.54, POST_Z + 0.16);

    // Subtle warm work-light under the chassis that illuminates when the car is raised on the lift
    this.underGlowLight = new THREE.PointLight(0xffd6a0, 0, 5.5, 1.6);
    this.underGlowLight.position.set(0, 0.42, 0.15);
    liftGroup.add(this.underGlowLight);

    this.group.add(liftGroup);

    // ---- 2. Mobile 2-Ton Hydraulic Shop Engine Hoist / Crane ("Cherry Picker") ----------------------------------
    this.craneRoot.name = 'garage_engine_crane';
    // Low-profile twin outrigger legs (designed to roll under a car's front bumper)
    for (const s of [-1, 1] as const) {
      const leg = this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.08, 0.08, 1.72), redSteel, s * 0.44, 0.11, 0.56);
      leg.rotation.y = s * 0.09;
      // Front & rear swivel caster wheels
      for (const cz of [-0.22, 1.32]) {
        const cx = s * (cz > 0 ? 0.52 : 0.38);
        this.addMesh(this.craneRoot, new THREE.CylinderGeometry(0.052, 0.052, 0.04, 12).rotateZ(Math.PI / 2), rubber, cx, 0.052, cz);
        this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.06, 0.05, 0.06), darkSteel, cx, 0.09, cz);
      }
    }
    // Rear crossbar & central mast tower
    this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.84, 0.09, 0.10), darkSteel, 0, 0.12, -0.22);
    this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.11, 1.56, 0.11), redSteel, 0, 0.88, -0.22);
    // Diagonal side brace struts
    for (const s of [-1, 1] as const) {
      const strut = this.addMesh(this.craneRoot, new THREE.BoxGeometry(0.05, 0.88, 0.05), darkSteel, s * 0.22, 0.52, -0.22);
      strut.rotation.z = s * 0.44;
    }
    // Push handle bars on back of mast
    for (const s of [-1, 1] as const) {
      this.addMesh(this.craneRoot, new THREE.CylinderGeometry(0.016, 0.016, 0.26, 8).rotateX(Math.PI / 2), rubber, s * 0.18, 1.15, -0.36);
    }

    // Tilted hydraulic long-ram bottle jack cylinder (mast -> boom)
    const ramBody = this.addMesh(this.craneRoot, new THREE.CylinderGeometry(0.048, 0.052, 0.88, 12), redSteel, 0, 1.02, 0.14);
    ramBody.rotation.x = 0.62;
    this.cranePiston = this.addMesh(this.craneRoot, new THREE.CylinderGeometry(0.025, 0.025, 0.72, 10), chrome, 0, 1.38, 0.39);
    this.cranePiston.rotation.x = 0.62;

    // Articulated lifting boom + telescoping inner jib arm
    this.craneBoomPivot.position.set(0, 1.62, -0.22);
    this.addMesh(this.craneBoomPivot, new THREE.BoxGeometry(0.10, 0.11, 1.48), redSteel, 0, 0, 0.68);
    this.addMesh(this.craneBoomPivot, new THREE.BoxGeometry(0.075, 0.085, 0.82), darkSteel, 0, 0, 1.56);
    this.addMesh(this.craneBoomPivot, new THREE.BoxGeometry(0.12, 0.12, 0.06), yellow, 0, 0, 1.96);

    // Gravity-vertical hook & load-leveler chain hanging from boom tip
    this.craneHookPivot.position.set(0, -0.05, 1.94);
    this.addMesh(this.craneHookPivot, new THREE.CylinderGeometry(0.014, 0.014, 0.36, 8), chrome, 0, -0.18, 0);
    // Load leveler crossbar + yellow hoist hook
    this.addMesh(this.craneHookPivot, new THREE.BoxGeometry(0.46, 0.04, 0.04), yellow, 0, -0.38, 0);
    for (const s of [-1, 1] as const) {
      const ch = this.addMesh(this.craneHookPivot, new THREE.CylinderGeometry(0.008, 0.008, 0.26, 6), chrome, s * 0.19, -0.50, 0);
      ch.rotation.z = s * 0.14;
    }

    // Detailed miniature V8 / Twin-Turbo Crate Engine Block hanging on the hoist
    this.craneEngine.position.set(0, -0.76, 0);
    // Aluminum V-block core + oil pan sump
    this.addMesh(this.craneEngine, new THREE.BoxGeometry(0.42, 0.32, 0.56), alum, 0, 0, 0);
    this.addMesh(this.craneEngine, new THREE.BoxGeometry(0.32, 0.12, 0.50), darkSteel, 0, -0.21, 0);
    // Twin angled cylinder banks + red anodized valve covers + tubular headers
    for (const s of [-1, 1] as const) {
      const head = this.addMesh(this.craneEngine, new THREE.BoxGeometry(0.18, 0.16, 0.54), alum, s * 0.22, 0.16, 0);
      head.rotation.z = -s * 0.55;
      const vc = this.addMesh(this.craneEngine, new THREE.BoxGeometry(0.16, 0.06, 0.52), valveRed, s * 0.27, 0.25, 0);
      vc.rotation.z = -s * 0.55;
      // Exhaust manifold runners
      for (let k = -1; k <= 1; k++) {
        this.addMesh(this.craneEngine, new THREE.CylinderGeometry(0.022, 0.022, 0.18, 8).rotateZ(Math.PI / 2), midSteel, s * 0.34, 0.12, k * 0.15);
      }
    }
    // Top intake plenum + front serpentine pulleys
    this.addMesh(this.craneEngine, new THREE.BoxGeometry(0.24, 0.12, 0.44), darkSteel, 0, 0.30, 0.02);
    this.addMesh(this.craneEngine, new THREE.CylinderGeometry(0.065, 0.065, 0.04, 14).rotateX(Math.PI / 2), midSteel, 0, -0.05, 0.30);
    this.addMesh(this.craneEngine, new THREE.CylinderGeometry(0.045, 0.045, 0.04, 12).rotateX(Math.PI / 2), chrome, 0.12, 0.09, 0.30);
    this.addMesh(this.craneEngine, new THREE.CylinderGeometry(0.045, 0.045, 0.04, 12).rotateX(Math.PI / 2), chrome, -0.12, 0.09, 0.30);

    this.craneHookPivot.add(this.craneEngine);
    this.craneBoomPivot.add(this.craneHookPivot);
    this.craneRoot.add(this.craneBoomPivot);
    this.group.add(this.craneRoot);

    this.applyPoses();
  }

  private mat<T extends THREE.Material>(m: T): T {
    this.disposables.push(m);
    return m;
  }

  private addMesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
    this.disposables.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  }

  /** Toggle or set the 2-post hydraulic car lift manually. */
  setLift(on: boolean) {
    this.liftOn = on;
    this.serviceTimer = 0;
    this.serviceAutoLower = false;
    // Lower/park crane if lifting car high so they never collide
    if (on && this.craneOn) this.craneOn = false;
  }

  /** Toggle or set the mobile engine hoist crane position (parked vs front engine bay). */
  setCrane(on: boolean) {
    this.craneOn = on;
    if (!on) this.hoistTimer = 0;
    // Lower car lift if bringing crane over the front hood
    if (on && this.liftOn) this.setLift(false);
  }

  /** Trigger a smooth hydraulic lift cycle for damage repair, oil change, or scheduled service. */
  triggerServiceCycle(keepRaised = false) {
    this.craneOn = false;
    this.liftOn = true;
    this.serviceTimer = keepRaised ? 0 : 4.2;
    this.serviceAutoLower = !keepRaised;
  }

  /** Roll the engine crane into the engine bay and run the engine-hoist drop/install animation. */
  triggerEngineSwap() {
    this.setLift(false);
    this.craneOn = true;
    this.hoistTimer = 3.2;
  }

  /** Smoothly advance hydraulic lift, swing arms, and rolling engine crane animations. */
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
    if (this.hoistTimer > 0) {
      this.hoistTimer = Math.max(0, this.hoistTimer - step);
    }

    const liftTarget = this.liftOn ? 1 : 0;
    const craneTarget = this.craneOn ? 1 : 0;
    const liftRate = this.liftOn ? 0.65 : 0.75;
    if (this.liftProgress < liftTarget) this.liftProgress = Math.min(liftTarget, this.liftProgress + step * liftRate);
    else if (this.liftProgress > liftTarget) this.liftProgress = Math.max(liftTarget, this.liftProgress - step * liftRate);

    const craneRate = 1.05;
    if (this.craneProgress < craneTarget) this.craneProgress = Math.min(craneTarget, this.craneProgress + step * craneRate);
    else if (this.craneProgress > craneTarget) this.craneProgress = Math.max(craneTarget, this.craneProgress - step * craneRate);

    // During an active swap (hoistTimer 3.2 -> 0), lower boom gently into bay then raise slightly
    const hoistTarget = this.hoistTimer > 1.0 ? 1 : (this.craneOn ? 0.32 : 0);
    this.hoistPhase += (hoistTarget - this.hoistPhase) * (1 - Math.exp(-step * 4.5));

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

    // 2. Engine Hoist Crane: rolls smoothly from parked staging spot to front engine bay
    const ct = smooth(this.craneProgress);
    this.craneRoot.position.lerpVectors(CRANE_PARK_POS, CRANE_BAY_POS, ct);
    // Smooth shortest-arc yaw interpolation from park (0.62 rad) to facing car (PI rad)
    this.craneRoot.rotation.y = CRANE_PARK_YAW + (CRANE_BAY_YAW - CRANE_PARK_YAW) * ct;

    // Boom angle tilts up when travelling/parked (-0.34 rad) and dips cleanly down over engine bay (-0.06 rad)
    const boomPitch = -0.34 + this.hoistPhase * 0.28;
    this.craneBoomPivot.rotation.x = boomPitch;
    // Counter-rotate hook so engine block always hangs dead-vertical under gravity
    this.craneHookPivot.rotation.x = -boomPitch;
    // Extend/retract hydraulic ram piston in sync with boom pitch
    const ramExt = Math.max(0, (-boomPitch - 0.06) / 0.28);
    this.cranePiston.position.set(0, 1.18 + ramExt * 0.22, 0.24 + ramExt * 0.16);
  }

  dispose() {
    this.group.removeFromParent();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }
}
