// 5-Minute Cinematic Replay System & Camera Track Editor (Content Creator Suite — OpenGrid).
// Records a rolling 300-second circular buffer at 20 Hz (~6,000 frames, < 1 MB RAM) of the player car
// and nearby AI/traffic cars. Supports Play/Pause, scrubbing, speed (0.25x..2x), Chase/Bumper/TV Panning/
// Orbit/Custom Keyframe Camera Track (Catmull-Rom spline), Photo Mode jump-in, and WebM video export!
import * as THREE from 'three/webgpu';
import { t } from './i18n';

export type ReplayCamMode = 'chase' | 'bumper' | 'tv' | 'orbit' | 'track';

export interface ReplayFrame {
  t: number;
  px: number; py: number; pz: number;
  qx: number; qy: number; qz: number; qw: number;
  speed: number;
  rpm: number;
  steer: number;
  brake: number;
  ai: { x: number; y: number; z: number; yaw: number }[];
}

export interface CameraKeyframe {
  frameIdx: number;
  pos: THREE.Vector3;
  lookAt: THREE.Vector3;
  fov: number;
}

export interface ReplayHooks {
  onApplyFrame(f: ReplayFrame): void;
  onOpenPhoto(): void;
  onExportMotec(): void;
  onExit(): void;
  onToast(title: string, detail: string): void;
  groundHeightAt?(x: number, z: number): number;
  isLineClear?(from: THREE.Vector3, to: THREE.Vector3): boolean;
  clampCamera?(focus: THREE.Vector3, desired: THREE.Vector3): THREE.Vector3;
  onJumpPosition?(pos: THREE.Vector3): void;
}

const SAMPLE_HZ = 20;
const MAX_SECONDS = 300; // 5-minute rolling replay buffer
const MAX_FRAMES = SAMPLE_HZ * MAX_SECONDS;

export class CinematicReplay {
  active = false;
  playing = true;
  speed = 1.0;
  camMode: ReplayCamMode = 'tv';
  cursor = 0; // float frame index
  keyframes: CameraKeyframe[] = [];

  private frames: (ReplayFrame | undefined)[] = new Array(MAX_FRAMES);
  private head = 0;
  private len = 0;
  private recAcc = 0;
  private recTime = 0;
  private el: HTMLElement;
  private orbitAz = 0.85;
  private tvAnchor = new THREE.Vector3();
  private tvAnchorFrame = -999;
  private savedFov = 62;
  private lastStreamPos = new THREE.Vector3(NaN, NaN, NaN);
  private recorder: MediaRecorder | null = null;
  private recChunks: Blob[] = [];
  private lastUiAt = 0;
  private qa = new THREE.Quaternion();
  private qb = new THREE.Quaternion();
  private camCarPos = new THREE.Vector3();
  private camCarEye = new THREE.Vector3();
  private camCand = new THREE.Vector3();
  private camFwd = new THREE.Vector3();
  private camRight = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private interpFrame: ReplayFrame = {
    t: 0, px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1,
    speed: 0, rpm: 0, steer: 0, brake: 0, ai: [],
  };

  constructor(
    private canvas: HTMLCanvasElement,
    private camera: THREE.PerspectiveCamera,
    private hooks: ReplayHooks,
  ) {
    this.el = document.getElementById('replay-ui')!;
    this.bindDom();
  }

  get frameCount() { return this.len; }
  get durationSec() { return this.len / SAMPLE_HZ; }
  get isRecordingVideo() { return this.recorder?.state === 'recording'; }

  private frameAt(i: number): ReplayFrame {
    const start = this.len === MAX_FRAMES ? this.head : 0;
    const raw = start + i;
    return this.frames[raw >= MAX_FRAMES ? raw - MAX_FRAMES : raw]!;
  }

  clear() {
    this.head = 0;
    this.len = 0;
    this.keyframes.length = 0;
    this.recAcc = 0;
    this.recTime = 0;
    this.cursor = 0;
  }

  /** Capture 20 Hz rolling 5-minute buffer while driving (O(1) ring buffer; reads AI array only on 20 Hz sample ticks). */
  record(
    dt: number,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    speed: number,
    rpm: number,
    steer: number,
    brake: number,
    aiCars: readonly { pos: THREE.Vector3; yaw?: number; root?: { rotation: { y: number } } }[],
  ) {
    if (this.active) return;
    this.recTime += dt;
    this.recAcc += dt;
    const step = 1 / SAMPLE_HZ;
    if (this.recAcc < step) return;
    this.recAcc = Math.min(this.recAcc - step, step);
    const nAi = Math.min(5, aiCars.length);
    const idx = this.head;
    let slot = this.frames[idx];
    if (!slot) {
      const ai: { x: number; y: number; z: number; yaw: number }[] = [];
      for (let i = 0; i < nAi; i++) {
        const c = aiCars[i];
        ai.push({ x: c.pos.x, y: c.pos.y, z: c.pos.z, yaw: c.yaw ?? c.root?.rotation.y ?? 0 });
      }
      slot = {
        t: this.recTime,
        px: pos.x, py: pos.y, pz: pos.z,
        qx: quat.x, qy: quat.y, qz: quat.z, qw: quat.w,
        speed, rpm, steer, brake, ai,
      };
      this.frames[idx] = slot;
    } else {
      slot.t = this.recTime;
      slot.px = pos.x; slot.py = pos.y; slot.pz = pos.z;
      slot.qx = quat.x; slot.qy = quat.y; slot.qz = quat.z; slot.qw = quat.w;
      slot.speed = speed; slot.rpm = rpm; slot.steer = steer; slot.brake = brake;
      while (slot.ai.length < nAi) slot.ai.push({ x: 0, y: 0, z: 0, yaw: 0 });
      slot.ai.length = nAi;
      for (let i = 0; i < nAi; i++) {
        const c = aiCars[i];
        const dst = slot.ai[i];
        dst.x = c.pos.x; dst.y = c.pos.y; dst.z = c.pos.z;
        dst.yaw = c.yaw ?? c.root?.rotation.y ?? 0;
      }
    }
    this.head = idx + 1 >= MAX_FRAMES ? 0 : idx + 1;
    if (this.len < MAX_FRAMES) this.len++;
  }

  enter(): boolean {
    if (this.len < 2) {
      this.hooks.onToast('REPLAY BUFFER EMPTY', 'Drive for a few seconds first to record a replay');
      return false;
    }
    this.active = true;
    this.playing = true;
    this.speed = 1.0;
    this.savedFov = this.camera.fov;
    this.orbitAz = 0.85;
    // Start 15 seconds before the end (or from start if shorter)
    this.cursor = Math.max(0, this.len - SAMPLE_HZ * 15);
    this.tvAnchorFrame = -999;
    this.lastStreamPos.set(NaN, NaN, NaN);
    this.renderUi();
    this.el.hidden = false;
    document.body.classList.add('replaymode');
    // Immediately apply the starting frame, trigger map streaming at the replay location, and place camera
    this.applyFrameAtCursor(0, true);
    return true;
  }

  exit() {
    if (!this.active) return;
    if (this.isRecordingVideo) this.stopVideoExport();
    this.active = false;
    this.el.hidden = true;
    document.body.classList.remove('replaymode');
    this.camera.fov = this.savedFov;
    this.camera.updateProjectionMatrix();
    this.hooks.onExit();
  }

  /** Temporarily hide/show the replay bar (e.g. while Photo Mode is open on top of a paused replay). */
  setUiHidden(hidden: boolean) {
    if (!this.active) return;
    this.el.hidden = hidden;
  }

  /** Re-apply the current interpolated car & AI poses without stepping playback or moving the camera. */
  applyCurrentFrame(): ReplayFrame | null {
    if (!this.active || this.len < 2) return null;
    return this.applyFrameAtCursor(0, false, false);
  }

  private sampleAtCursor(): { interp: ReplayFrame; q: THREE.Quaternion } {
    const i0 = Math.max(0, Math.min(this.len - 2, Math.floor(this.cursor)));
    const i1 = i0 + 1;
    const f = this.cursor - i0;
    const a = this.frameAt(i0), b = this.frameAt(i1);

    const qa = this.qa.set(a.qx, a.qy, a.qz, a.qw);
    const qb = this.qb.set(b.qx, b.qy, b.qz, b.qw);
    qa.slerp(qb, f).normalize();
    const interp = this.interpFrame;
    interp.t = a.t + (b.t - a.t) * f;
    interp.px = a.px + (b.px - a.px) * f;
    interp.py = a.py + (b.py - a.py) * f;
    interp.pz = a.pz + (b.pz - a.pz) * f;
    interp.qx = qa.x; interp.qy = qa.y; interp.qz = qa.z; interp.qw = qa.w;
    interp.speed = a.speed + (b.speed - a.speed) * f;
    interp.rpm = a.rpm + (b.rpm - a.rpm) * f;
    interp.steer = a.steer + (b.steer - a.steer) * f;
    interp.brake = a.brake + (b.brake - a.brake) * f;
    const nAi = a.ai.length;
    while (interp.ai.length < nAi) interp.ai.push({ x: 0, y: 0, z: 0, yaw: 0 });
    interp.ai.length = nAi;
    for (let idx = 0; idx < nAi; idx++) {
      const c = a.ai[idx];
      const d = b.ai[idx] ?? c;
      const dst = interp.ai[idx];
      dst.x = c.x + (d.x - c.x) * f;
      dst.y = c.y + (d.y - c.y) * f;
      dst.z = c.z + (d.z - c.z) * f;
      dst.yaw = d.yaw;
    }
    return { interp, q: qa };
  }

  private applyFrameAtCursor(dt: number, forceJump = false, moveCamera = true): ReplayFrame {
    const { interp, q } = this.sampleAtCursor();
    const carPos = this.camCarPos.set(interp.px, interp.py, interp.pz);
    if (forceJump || !Number.isFinite(this.lastStreamPos.x) || this.lastStreamPos.distanceTo(carPos) > 40) {
      this.lastStreamPos.copy(carPos);
      this.hooks.onJumpPosition?.(carPos);
    }
    this.hooks.onApplyFrame(interp);
    if (moveCamera) this.updateCamera(dt, interp, q);
    return interp;
  }

  /** Step replay playback & position the cinematic camera. */
  update(dt: number): ReplayFrame | null {
    if (!this.active || this.len < 2) return null;
    let looped = false;
    if (this.playing) {
      this.cursor += dt * SAMPLE_HZ * this.speed;
      if (this.cursor >= this.len - 1) {
        this.cursor = 0; // loop smoothly
        this.tvAnchorFrame = -999;
        looped = true;
      }
    }
    const interp = this.applyFrameAtCursor(dt, looped, true);

    const now = performance.now();
    if (now - this.lastUiAt > 120) {
      this.lastUiAt = now;
      const scrub = this.el.querySelector<HTMLInputElement>('#rp-scrub');
      if (scrub) scrub.value = String(Math.round(this.cursor));
      const lbl = this.el.querySelector('#rp-time');
      if (lbl) lbl.textContent = `${(this.cursor / SAMPLE_HZ).toFixed(1)}s / ${(this.len / SAMPLE_HZ).toFixed(1)}s · ${Math.round(Math.abs(interp.speed) * 3.6)} km/h`;
    }
    return interp;
  }

  private updateCamera(dt: number, fr: ReplayFrame, q: THREE.Quaternion) {
    const carPos = this.camCarPos.set(fr.px, fr.py, fr.pz);
    const carEye = this.camCarEye.set(fr.px, fr.py + 0.75, fr.pz);
    const fwd = this.camFwd.set(0, 0, 1).applyQuaternion(q);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1);
    else fwd.normalize();
    const right = this.camRight.set(fwd.z, 0, -fwd.x);

    const clampGround = (p: THREE.Vector3, pad = 0.45) => {
      const gY = this.hooks.groundHeightAt?.(p.x, p.z) ?? (carPos.y - 0.5);
      if (p.y < gY + pad) p.y = gY + pad;
      return p;
    };

    if (this.camMode === 'track' && this.keyframes.length >= 2) {
      const sorted = [...this.keyframes].sort((x, y) => x.frameIdx - y.frameIdx);
      const pts = sorted.map((k) => k.pos);
      const looks = sorted.map((k) => k.lookAt);
      const minF = sorted[0].frameIdx, maxF = Math.max(minF + 1, sorted[sorted.length - 1].frameIdx);
      const u = Math.max(0, Math.min(1, (this.cursor - minF) / (maxF - minF)));
      const posCurve = new THREE.CatmullRomCurve3(pts);
      const lookCurve = new THREE.CatmullRomCurve3(looks);
      this.camera.position.copy(clampGround(posCurve.getPoint(u)));
      this.camera.lookAt(lookCurve.getPoint(u));
      this.camera.updateMatrixWorld();
      return;
    }

    if (this.camMode === 'bumper') {
      this.camera.position.copy(carPos).addScaledVector(fwd, 2.05);
      this.camera.position.y += 0.42;
      this.camLook.copy(carPos).addScaledVector(fwd, 24);
      this.camLook.y += 0.4;
      this.camera.lookAt(this.camLook);
      if (this.camera.fov !== 68) { this.camera.fov = 68; this.camera.updateProjectionMatrix(); }
      this.camera.updateMatrixWorld();
      return;
    }

    if (this.camMode === 'chase') {
      this.camCand.copy(carPos).addScaledVector(fwd, -5.6);
      this.camCand.y += 1.85;
      clampGround(this.camCand, 0.55);
      if (this.hooks.clampCamera) this.hooks.clampCamera(carEye, this.camCand);
      this.camera.position.copy(this.camCand);
      this.camLook.copy(carPos).addScaledVector(fwd, 8);
      this.camLook.y += 0.65;
      this.camera.lookAt(this.camLook);
      if (this.camera.fov !== 60) { this.camera.fov = 60; this.camera.updateProjectionMatrix(); }
      this.camera.updateMatrixWorld();
      return;
    }

    if (this.camMode === 'orbit') {
      this.orbitAz += dt * 0.42;
      this.camCand.set(
        carPos.x + Math.sin(this.orbitAz) * 6.5,
        carPos.y + 1.9,
        carPos.z + Math.cos(this.orbitAz) * 6.5,
      );
      clampGround(this.camCand, 0.55);
      if (this.hooks.clampCamera) this.hooks.clampCamera(carEye, this.camCand);
      this.camera.position.copy(this.camCand);
      this.camera.lookAt(carPos.x, carPos.y + 0.55, carPos.z);
      if (this.camera.fov !== 50) { this.camera.fov = 50; this.camera.updateProjectionMatrix(); }
      this.camera.updateMatrixWorld();
      return;
    }

    // TV Trackside Panning camera: raycast-verified roadside broadcast angle (NEVER inside a building or off-map!)
    const anchorDist = this.tvAnchor.distanceTo(carPos);
    const anchorBlocked = this.tvAnchorFrame !== -999 && this.hooks.isLineClear ? !this.hooks.isLineClear(carEye, this.tvAnchor) : false;
    if (this.tvAnchorFrame === -999 || Math.abs(this.cursor - this.tvAnchorFrame) > SAMPLE_HZ * 5 || anchorDist > 48 || anchorDist < 2.2 || anchorBlocked) {
      this.tvAnchorFrame = this.cursor;
      const sideSign = Math.floor(this.cursor / 60) % 2 === 0 ? 1 : -1;
      // Candidate offsets [forward m, lateral m, height m] ordered from elevated curb broadcast (avoids direct headlight glare) -> safe avenue chase
      const cands: [number, number, number][] = [
        [14.0,  sideSign * 6.4, 3.7],
        [14.0, -sideSign * 6.4, 3.7],
        [12.5,  sideSign * 4.8, 3.3],
        [12.5, -sideSign * 4.8, 3.3],
        [11.0,  sideSign * 3.4, 2.8],
        [11.0, -sideSign * 3.4, 2.8],
        [-10.5, sideSign * 4.5, 3.0],
        [-10.5,-sideSign * 4.5, 3.0],
        [12.0,  0.0,            5.0],
        [-7.5,  0.0,            2.6],
      ];
      let found = false;
      for (const [fOff, rOff, yOff] of cands) {
        this.camCand.copy(carPos).addScaledVector(fwd, fOff).addScaledVector(right, rOff);
        this.camCand.y = carPos.y + yOff;
        clampGround(this.camCand, 1.1);
        if (!this.hooks.isLineClear || this.hooks.isLineClear(carEye, this.camCand)) {
          this.tvAnchor.copy(this.camCand);
          found = true;
          break;
        }
      }
      if (!found) {
        this.camCand.copy(carPos).addScaledVector(fwd, -5.8);
        this.camCand.y = carPos.y + 2.0;
        clampGround(this.camCand, 0.7);
        if (this.hooks.clampCamera) this.hooks.clampCamera(carEye, this.camCand);
        this.tvAnchor.copy(this.camCand);
      }
    }
    this.camera.position.copy(this.tvAnchor);
    this.camera.lookAt(carPos.x, carPos.y + 0.6, carPos.z);
    const dist = this.tvAnchor.distanceTo(carPos);
    const nextFov = Math.max(28, Math.min(54, 58 - dist * 0.45));
    if (Math.abs(this.camera.fov - nextFov) > 0.05) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.updateMatrixWorld();
  }

  addKeyframe() {
    if (this.len === 0) return;
    const idx = Math.round(this.cursor);
    const fr = this.frameAt(Math.min(this.len - 1, Math.max(0, idx)));
    if (!fr) return;
    this.keyframes.push({
      frameIdx: idx,
      pos: this.camera.position.clone(),
      lookAt: new THREE.Vector3(fr.px, fr.py + 0.6, fr.pz),
      fov: this.camera.fov,
    });
    this.hooks.onToast('🎥 KEYFRAME ADDED', `${this.keyframes.length} camera points on spline track`);
    this.renderUi();
  }

  toggleVideoExport() {
    if (this.isRecordingVideo) { this.stopVideoExport(); return; }
    if (typeof MediaRecorder === 'undefined' || !this.canvas.captureStream) {
      this.hooks.onToast('EXPORT UNSUPPORTED', 'Browser MediaRecorder not available');
      return;
    }
    try {
      const stream = this.canvas.captureStream(30);
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
      this.recChunks = [];
      this.recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
      this.recorder.ondataavailable = (e) => { if (e.data.size > 0) this.recChunks.push(e.data); };
      this.recorder.onstop = () => {
        const blob = new Blob(this.recChunks, { type: 'video/webm' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `opengrid_replay_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.webm`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        this.hooks.onToast('🎬 VIDEO EXPORTED', `${(blob.size / 1e6).toFixed(1)} MB WebM saved`);
        this.renderUi();
      };
      this.recorder.start(250);
      this.playing = true;
      this.hooks.onToast('🔴 RECORDING REPLAY', 'Click Stop Export when finished to download .webm');
      this.renderUi();
    } catch {
      this.hooks.onToast('EXPORT FAILED', 'Could not start canvas video capture');
    }
  }

  stopVideoExport() {
    if (this.recorder && this.recorder.state === 'recording') this.recorder.stop();
  }

  private bindDom() {
    this.el.addEventListener('input', (e) => {
      const inp = e.target as HTMLInputElement;
      if (inp?.id === 'rp-scrub') {
        this.cursor = Number(inp.value);
        this.playing = false;
        this.tvAnchorFrame = -999;
        if (this.active && this.len >= 2) this.applyFrameAtCursor(0, true, true);
      }
    });
    this.el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-rp]');
      if (!b) return;
      const act = b.dataset.rp!;
      const v = b.dataset.v ?? '';
      if (act === 'play') { this.playing = !this.playing; this.renderUi(); }
      else if (act === 'spd') { this.speed = Number(v); this.renderUi(); }
      else if (act === 'cam') {
        this.camMode = v as ReplayCamMode;
        this.tvAnchorFrame = -999;
        if (this.active && this.len >= 2) this.applyFrameAtCursor(0, false, true);
        this.renderUi();
      }
      else if (act === 'kf-add') { this.addKeyframe(); }
      else if (act === 'kf-clear') { this.keyframes.length = 0; this.renderUi(); }
      else if (act === 'photo') { this.playing = false; this.hooks.onOpenPhoto(); }
      else if (act === 'motec') { this.hooks.onExportMotec(); }
      else if (act === 'export') { this.toggleVideoExport(); }
      else if (act === 'exit') { this.exit(); }
    });
  }

  private renderUi() {
    const camBtn = (m: ReplayCamMode, lbl: string) =>
      `<button class="chip ${this.camMode === m ? 'on' : ''}" data-rp="cam" data-v="${m}">${lbl}</button>`;
    const spdBtn = (s: number) =>
      `<button class="chip ${this.speed === s ? 'on' : ''}" data-rp="spd" data-v="${s}">${s}×</button>`;
    this.el.innerHTML = `<div class="rp-bar">
      <div class="rp-top">
        <b>🎬 ${t('replay.title')}</b>
        <span id="rp-time">${(this.cursor / SAMPLE_HZ).toFixed(1)}s / ${(this.len / SAMPLE_HZ).toFixed(1)}s</span>
        <div class="rp-btns">
          <button class="chip" data-rp="photo">📸 Photo</button>
          <button class="chip" data-rp="motec">📊 MoTeC .ld</button>
          <button class="chip ${this.isRecordingVideo ? 'on' : ''}" data-rp="export">${this.isRecordingVideo ? '⏹ Stop & Save .webm' : `🎥 ${t('replay.export_video')}`}</button>
          <button class="chip" data-rp="exit">Exit [T / Esc]</button>
        </div>
      </div>
      <input id="rp-scrub" type="range" min="0" max="${Math.max(1, this.len - 1)}" value="${Math.round(this.cursor)}" />
      <div class="rp-row">
        <button class="primary small" data-rp="play">${this.playing ? '⏸ Pause' : '▶ Play'}</button>
        <span class="dim">SPEED</span>${[0.25, 0.5, 1, 2].map(spdBtn).join('')}
        <span class="dim">CAMERA</span>
        ${camBtn('tv', 'TV Pan')}${camBtn('chase', 'Chase')}${camBtn('bumper', 'Bumper')}${camBtn('orbit', 'Orbit')}${camBtn('track', `Track (${this.keyframes.length})`)}
        <button class="chip" data-rp="kf-add">+ Keyframe</button>
        ${this.keyframes.length ? '<button class="chip" data-rp="kf-clear">Clear</button>' : ''}
      </div>
    </div>`;
  }
}
