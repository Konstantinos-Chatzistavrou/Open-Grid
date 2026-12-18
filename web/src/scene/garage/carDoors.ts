// Interactive Garage Vehicle Parts Controller (Open Grid):
// Smoothly opens/closes Left Door, Right Door, Hood (via CarCustom.setHoodOpen),
// Rear Trunk / Engine Decklid, and Showroom Headlights for EVERY car in the garage,
// plus provides driver cockpit seat coordinates for "Get Inside Car" mode.
import * as THREE from 'three/webgpu';
import type { CarVisual } from '../car';

export type CarPartToggle = 'doorL' | 'doorR' | 'hood' | 'trunk' | 'lights';

export interface GarageCarPartsState {
  doorL: boolean;
  doorR: boolean;
  hood: boolean;
  trunk: boolean;
  lights: boolean;
}

const SCISSOR_RE = /valenza|kronos|aether|basilisk|strix/i;

export class GarageCarInteractController {
  readonly group = new THREE.Group();
  readonly state: GarageCarPartsState = {
    doorL: false,
    doorR: false,
    hood: false,
    trunk: false,
    lights: false,
  };

  private frac = { doorL: 0, doorR: 0, hood: 0, trunk: 0 };
  private carId = '';
  private scissorStyle = false;

  // Fallback color-matched showroom articulated panels (used when a car GLB has a unified body mesh)
  private doorLPivot: THREE.Group | null = null;
  private doorRPivot: THREE.Group | null = null;
  private trunkPivot: THREE.Group | null = null;
  private trunkBay: THREE.Group | null = null;
  private paintMat: THREE.MeshPhysicalNodeMaterial | null = null;
  private realDoorL: THREE.Object3D[] = [];
  private realDoorR: THREE.Object3D[] = [];
  private realTrunk: THREE.Object3D[] = [];
  private restMap = new Map<THREE.Object3D, { pos: THREE.Vector3; quat: THREE.Quaternion }>();
  private halfW = 0.94;
  private doorHingeZ = 0.62;
  private doorBaseY = 0.66;
  private trunkHingeZ = -1.25;
  private trunkBaseY = 0.96;

  constructor() {
    this.group.name = 'garage_car_interactive_parts';
  }

  /** Rebind to the currently loaded garage car visual (measures bounds & matches paint). */
  bindCar(visual: CarVisual, carId: string, paintHex: number): void {
    this.carId = carId;
    this.scissorStyle = SCISSOR_RE.test(carId);
    this.clearOverlay();
    this.realDoorL = [];
    this.realDoorR = [];
    this.realTrunk = [];
    this.restMap.clear();

    // Measure car bounding box in model space
    const box = new THREE.Box3().setFromObject(visual.model);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    if (!box.isEmpty()) {
      box.getSize(size);
      box.getCenter(center);
    } else {
      size.set(1.9, 1.25, 4.5);
      center.set(0, 0.62, 0);
    }
    this.halfW = THREE.MathUtils.clamp(size.x * 0.49, 0.78, 1.12);
    this.doorHingeZ = center.z + size.z * 0.14;
    this.doorBaseY = Math.max(0.45, box.min.y + size.y * 0.46);
    this.trunkHingeZ = center.z - size.z * 0.28;
    this.trunkBaseY = Math.max(0.62, box.min.y + size.y * 0.72);

    // Detect if the GLB already has separable door / trunk sub-meshes
    visual.model.traverse((obj) => {
      const n = obj.name.toLowerCase();
      if (!n) return;
      if (/door.*(l|left)|left.*door/.test(n)) this.realDoorL.push(obj);
      else if (/door.*(r|right)|right.*door/.test(n)) this.realDoorR.push(obj);
      else if (/trunk|boot|decklid|engine_cover/.test(n)) this.realTrunk.push(obj);
    });

    this.paintMat = new THREE.MeshPhysicalNodeMaterial({
      color: paintHex,
      metalness: 0.52,
      roughness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const trimMat = new THREE.MeshStandardNodeMaterial({ color: 0x151821, roughness: 0.62, metalness: 0.25 });
    const glassMat = new THREE.MeshPhysicalNodeMaterial({
      color: 0x0b121c,
      roughness: 0.06,
      metalness: 0.15,
      transparent: true,
      opacity: 0.56,
    });
    const ledRedMat = new THREE.MeshBasicMaterial({ color: 0xff2244 });
    const ledCyanMat = new THREE.MeshBasicMaterial({ color: 0x00e5ff });

    const buildDoor = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.name = side < 0 ? 'interact_door_l' : 'interact_door_r';
      pivot.position.set(side * this.halfW, this.doorBaseY, this.doorHingeZ);

      // Door length runs backwards along -Z from A-pillar hinge
      const doorLen = Math.min(1.32, Math.max(0.95, size.z * 0.27));
      const doorH = Math.min(0.56, Math.max(0.42, size.y * 0.44));

      const outerSkin = new THREE.Mesh(new THREE.BoxGeometry(0.065, doorH, doorLen), this.paintMat!);
      outerSkin.position.set(-side * 0.015, 0, -doorLen * 0.5);
      outerSkin.userData.carPart = side < 0 ? 'doorL' : 'doorR';
      pivot.add(outerSkin);

      // Sculpted inner door card + armrest + pull handle
      const innerCard = new THREE.Mesh(new THREE.BoxGeometry(0.035, doorH * 0.86, doorLen * 0.92), trimMat);
      innerCard.position.set(-side * 0.052, -0.01, -doorLen * 0.5);
      innerCard.userData.carPart = side < 0 ? 'doorL' : 'doorR';
      pivot.add(innerCard);

      // Frameless tinted side window
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.02, doorH * 0.62, doorLen * 0.82), glassMat);
      win.position.set(-side * 0.055, doorH * 0.72, -doorLen * 0.52);
      win.rotation.z = side * 0.24;
      win.userData.carPart = side < 0 ? 'doorL' : 'doorR';
      pivot.add(win);

      // Side wing mirror + red safety door-open warning LED on trailing edge
      const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.075, 0.11), this.paintMat!);
      mirror.position.set(side * 0.09, doorH * 0.44, -0.14);
      pivot.add(mirror);

      const safetyLed = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.065, 0.025), ledRedMat);
      safetyLed.position.set(-side * 0.045, -doorH * 0.15, -doorLen + 0.03);
      pivot.add(safetyLed);

      pivot.visible = false;
      return pivot;
    };

    if (this.realDoorL.length === 0) {
      this.doorLPivot = buildDoor(-1);
      this.group.add(this.doorLPivot);
    }
    if (this.realDoorR.length === 0) {
      this.doorRPivot = buildDoor(1);
      this.group.add(this.doorRPivot);
    }

    if (this.realTrunk.length === 0) {
      const trunkLen = Math.min(1.05, Math.max(0.65, size.z * 0.21));
      const trunkW = Math.min(1.48, Math.max(1.05, size.x * 0.72));

      const pivot = new THREE.Group();
      pivot.name = 'interact_trunk';
      pivot.position.set(0, this.trunkBaseY, this.trunkHingeZ);
      const lid = new THREE.Mesh(new THREE.BoxGeometry(trunkW, 0.05, trunkLen), this.paintMat);
      lid.position.set(0, 0.02, -trunkLen * 0.5);
      lid.userData.carPart = 'trunk';
      pivot.add(lid);
      const louver = new THREE.Mesh(new THREE.BoxGeometry(trunkW * 0.74, 0.025, trunkLen * 0.68), glassMat);
      louver.position.set(0, 0.048, -trunkLen * 0.48);
      pivot.add(louver);
      pivot.visible = false;
      this.trunkPivot = pivot;
      this.group.add(pivot);

      // Illuminated rear trunk / mid-engine display bay revealed when trunk opens
      const bay = new THREE.Group();
      bay.name = 'interact_trunk_bay';
      bay.position.set(0, this.trunkBaseY - 0.14, this.trunkHingeZ - trunkLen * 0.52);
      const tub = new THREE.Mesh(new THREE.BoxGeometry(trunkW * 0.88, 0.22, trunkLen * 0.84), trimMat);
      bay.add(tub);
      for (const sx of [-0.26, 0.26]) {
        const intake = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.095, trunkLen * 0.62, 12), this.paintMat);
        intake.rotation.x = Math.PI / 2;
        intake.position.set(sx, 0.12, 0);
        bay.add(intake);
      }
      const strip = new THREE.Mesh(new THREE.BoxGeometry(trunkW * 0.78, 0.02, 0.025), ledCyanMat);
      strip.position.set(0, 0.18, trunkLen * 0.34);
      bay.add(strip);
      bay.visible = false;
      this.trunkBay = bay;
      this.group.add(bay);
    }

    this.syncPaint(paintHex);
  }

  syncPaint(paintHex: number): void {
    if (this.paintMat) this.paintMat.color.setHex(paintHex);
  }

  toggle(part: CarPartToggle): boolean {
    this.state[part] = !this.state[part];
    return this.state[part];
  }

  set(part: CarPartToggle, open: boolean): void {
    this.state[part] = open;
  }

  resetAll(): void {
    this.state.doorL = false;
    this.state.doorR = false;
    this.state.hood = false;
    this.state.trunk = false;
    this.state.lights = false;
  }

  /** Step smooth hinge animations and sync hood/lights with the active CarVisual. */
  update(dt: number, visual: CarVisual | null, workshopHoodOpen: number): void {
    const k = Math.min(1, Math.max(0.001, dt) * 6.5);
    this.frac.doorL += ((this.state.doorL ? 1 : 0) - this.frac.doorL) * k;
    this.frac.doorR += ((this.state.doorR ? 1 : 0) - this.frac.doorR) * k;
    this.frac.hood += ((this.state.hood ? 1 : 0) - this.frac.hood) * k;
    this.frac.trunk += ((this.state.trunk ? 1 : 0) - this.frac.trunk) * k;

    if (visual) {
      visual.custom.setHoodOpen(Math.max(workshopHoodOpen, this.frac.hood));
      if (this.state.lights) {
        visual.lightsOn = true;
        visual.dim = 0.28;
        visual.applyHeadlights();
      } else if (visual.dim > 0.05) {
        visual.dim = 0.015;
        visual.applyHeadlights();
      }
    }

    // Apply Door L
    if (this.doorLPivot) {
      const f = this.frac.doorL;
      this.doorLPivot.visible = f > 0.015;
      if (this.scissorStyle) {
        this.doorLPivot.rotation.set(f * 0.88, -f * 0.32, -f * 0.28);
      } else {
        this.doorLPivot.rotation.set(0, -f * 1.12, 0);
      }
    } else if (this.realDoorL.length > 0) {
      this.rotateRealNodes(this.realDoorL, new THREE.Vector3(-this.halfW, this.doorBaseY, this.doorHingeZ), new THREE.Vector3(0, 1, 0), -this.frac.doorL * 1.05);
    }

    // Apply Door R
    if (this.doorRPivot) {
      const f = this.frac.doorR;
      this.doorRPivot.visible = f > 0.015;
      if (this.scissorStyle) {
        this.doorRPivot.rotation.set(f * 0.88, f * 0.32, f * 0.28);
      } else {
        this.doorRPivot.rotation.set(0, f * 1.12, 0);
      }
    } else if (this.realDoorR.length > 0) {
      this.rotateRealNodes(this.realDoorR, new THREE.Vector3(this.halfW, this.doorBaseY, this.doorHingeZ), new THREE.Vector3(0, 1, 0), this.frac.doorR * 1.05);
    }

    // Apply Trunk
    if (this.trunkPivot) {
      const f = this.frac.trunk;
      this.trunkPivot.visible = f > 0.015;
      this.trunkPivot.rotation.set(f * 0.92, 0, 0);
      if (this.trunkBay) this.trunkBay.visible = f > 0.04;
    } else if (this.realTrunk.length > 0) {
      this.rotateRealNodes(this.realTrunk, new THREE.Vector3(0, this.trunkBaseY, this.trunkHingeZ), new THREE.Vector3(1, 0, 0), this.frac.trunk * 0.85);
    }
  }

  /** Detect direct tap/click on a car zone (left door, right door, hood, trunk) while walking around the car. */
  pickPartFromHit(hitLocalPos: THREE.Vector3): CarPartToggle | null {
    if (hitLocalPos.z > 0.72) return 'hood';
    if (hitLocalPos.z < -0.95) return 'trunk';
    if (hitLocalPos.x < -0.22) return 'doorL';
    if (hitLocalPos.x > 0.22) return 'doorR';
    return null;
  }

  /** World-space driver cockpit eye position inside the car on the garage lift. */
  getDriverSeatWorld(holderPos: THREE.Vector3, driverSeatM?: [number, number, number]): THREE.Vector3 {
    const sx = driverSeatM ? -driverSeatM[0] : -0.38;
    const sy = driverSeatM ? Math.max(0.88, driverSeatM[1] + 0.68) : 1.04;
    const sz = driverSeatM ? driverSeatM[2] + 0.14 : -0.18;
    return new THREE.Vector3(holderPos.x + sx, holderPos.y + sy, holderPos.z + sz);
  }

  private rotateRealNodes(nodes: THREE.Object3D[], pivot: THREE.Vector3, axis: THREE.Vector3, angle: number): void {
    const q = new THREE.Quaternion().setFromAxisAngle(axis, angle);
    const tmp = new THREE.Vector3();
    for (const n of nodes) {
      let rest = this.restMap.get(n);
      if (!rest) {
        rest = { pos: n.position.clone(), quat: n.quaternion.clone() };
        this.restMap.set(n, rest);
      }
      if (Math.abs(angle) < 1e-4) {
        n.position.copy(rest.pos);
        n.quaternion.copy(rest.quat);
      } else {
        tmp.copy(rest.pos).sub(pivot).applyQuaternion(q).add(pivot);
        n.position.copy(tmp);
        n.quaternion.multiplyQuaternions(q, rest.quat);
      }
      n.updateMatrix();
    }
  }

  private clearOverlay(): void {
    while (this.group.children.length > 0) {
      const ch = this.group.children[0];
      ch.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.geometry?.dispose();
      });
      this.group.remove(ch);
    }
    this.paintMat?.dispose();
    this.paintMat = null;
    this.doorLPivot = null;
    this.doorRPivot = null;
    this.trunkPivot = null;
    this.trunkBay = null;
  }

  dispose(): void {
    this.clearOverlay();
    this.group.removeFromParent();
  }
}
