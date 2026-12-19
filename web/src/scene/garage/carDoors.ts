// Interactive Garage Vehicle Parts Controller (Open Grid):
// Smoothly opens/closes the REAL modular Left Door, Right Door, Hood, Rear Trunk / Engine Decklid
// (hinged via CarVisual.modularPanels — zero fake floating box overlays), plus Showroom Headlights
// and driver cockpit seat coordinates for "Get Inside Car" mode.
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
  private boundVisual: CarVisual | null = null;
  private carId = '';

  constructor() {
    this.group.name = 'garage_car_interactive_parts';
  }

  /** Rebind to the currently loaded garage car visual. */
  bindCar(visual: CarVisual, carId: string, _paintHex: number): void {
    // Close any previously bound car cleanly before switching
    if (this.boundVisual && this.boundVisual !== visual) {
      this.applyPivots(this.boundVisual, 0, 0, 0, 0);
    }
    this.boundVisual = visual;
    this.carId = carId;
    this.frac.doorL = 0;
    this.frac.doorR = 0;
    this.frac.hood = 0;
    this.frac.trunk = 0;
    this.applyPivots(visual, 0, 0, 0, 0);
  }

  /** Paint is shared directly with the real car material (CarVisual.paint); no overlay tinting needed. */
  syncPaint(_paintHex: number): void {
    void this.carId;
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
    this.frac.doorL = 0;
    this.frac.doorR = 0;
    this.frac.hood = 0;
    this.frac.trunk = 0;
    if (this.boundVisual) {
      this.applyPivots(this.boundVisual, 0, 0, 0, 0);
    }
  }

  /** Step smooth hinge animations on the real modular panel pivots & sync lights with the active CarVisual. */
  update(dt: number, visual: CarVisual | null, workshopHoodOpen: number): void {
    const k = Math.min(1, Math.max(0.001, dt) * 6.5);
    this.frac.doorL += ((this.state.doorL ? 1 : 0) - this.frac.doorL) * k;
    this.frac.doorR += ((this.state.doorR ? 1 : 0) - this.frac.doorR) * k;
    this.frac.hood += ((this.state.hood ? 1 : 0) - this.frac.hood) * k;
    this.frac.trunk += ((this.state.trunk ? 1 : 0) - this.frac.trunk) * k;

    if (Math.abs(this.frac.doorL) < 1e-4 && !this.state.doorL) this.frac.doorL = 0;
    if (Math.abs(this.frac.doorR) < 1e-4 && !this.state.doorR) this.frac.doorR = 0;
    if (Math.abs(this.frac.hood) < 1e-4 && !this.state.hood) this.frac.hood = 0;
    if (Math.abs(this.frac.trunk) < 1e-4 && !this.state.trunk) this.frac.trunk = 0;

    if (!visual) return;
    this.boundVisual = visual;

    const hoodF = Math.max(workshopHoodOpen, this.frac.hood);
    this.applyPivots(visual, this.frac.doorL, this.frac.doorR, hoodF, this.frac.trunk);

    if (this.state.lights) {
      visual.lightsOn = true;
      visual.dim = 0.28;
      visual.applyHeadlights();
    } else if (visual.dim > 0.05) {
      visual.dim = 0.015;
      visual.applyHeadlights();
    }
  }

  private applyPivots(visual: CarVisual, doorL: number, doorR: number, hood: number, trunk: number): void {
    visual.custom.setHoodOpen(hood);
    const rig = visual.modularPanels;
    if (!rig) return;

    // Model space: +X = left, +Y = up, +Z = forward.
    // Left door (+X) hinged at front A-pillar swings rear edge (-Z) OUTWARD toward +X via NEGATIVE Y rotation.
    // Right door (-X) hinged at front A-pillar swings rear edge (-Z) OUTWARD toward -X via POSITIVE Y rotation.
    if (rig.scissorDoors) {
      rig.doorLPivot.rotation.order = 'YXZ';
      rig.doorLPivot.rotation.set(doorL * 0.82, -doorL * 0.28, -doorL * 0.20);
      rig.doorRPivot.rotation.order = 'YXZ';
      rig.doorRPivot.rotation.set(doorR * 0.82, doorR * 0.28, doorR * 0.20);
    } else {
      rig.doorLPivot.rotation.order = 'XYZ';
      rig.doorLPivot.rotation.set(0, -doorL * 1.06, 0);
      rig.doorRPivot.rotation.order = 'XYZ';
      rig.doorRPivot.rotation.set(0, doorR * 1.06, 0);
    }
    rig.doorLPivot.updateMatrix();
    rig.doorRPivot.updateMatrix();

    // Trunk / rear decklid (-Z) hinged at front edge lifts rear lip (-Z) UPWARD via POSITIVE X rotation.
    rig.trunkPivot.rotation.set(trunk * rig.trunkMaxAngle, 0, 0);
    rig.trunkPivot.updateMatrix();

    rig.updateVisuals(doorL, doorR, hood, trunk);
  }

  /** Detect direct tap/click on a car zone in model space (+X = left, +Z = front) while walking around the car. */
  pickPartFromHit(hitLocalPos: THREE.Vector3): CarPartToggle | null {
    if (hitLocalPos.z > 0.72) return 'hood';
    if (hitLocalPos.z < -0.95) return 'trunk';
    if (hitLocalPos.x > 0.22) return 'doorL';
    if (hitLocalPos.x < -0.22) return 'doorR';
    return null;
  }

  /** World-space driver cockpit eye position inside the car on the garage lift. */
  getDriverSeatWorld(holderPos: THREE.Vector3, driverSeatM?: [number, number, number]): THREE.Vector3 {
    const sx = driverSeatM ? -driverSeatM[0] : 0.38;
    const sy = driverSeatM ? Math.max(0.88, driverSeatM[1] + 0.68) : 1.04;
    const sz = driverSeatM ? driverSeatM[2] + 0.14 : -0.18;
    return new THREE.Vector3(holderPos.x + sx, holderPos.y + sy, holderPos.z + sz);
  }

  dispose(): void {
    this.resetAll();
    this.boundVisual = null;
    this.group.removeFromParent();
  }
}
