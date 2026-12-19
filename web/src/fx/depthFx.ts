// 'ultra' preset: wet-road reflections WITHOUT a wide MRT scene pass. The heavy way (fx/gtaoTraa.ts, preset 'max') writes
// velocity + normal + reflect-weight attachments for every pixel, which on the shared-memory iGPU costs ~3 ms and cannot hold
// 30 fps at full resolution. Here the scene pass stays the plain single-attachment one (shared with high/medium/low): the
// view normal is rebuilt from depth in one small half-res pass, and "wet" means every up-facing surface (roads, pavement,
// car roofs) reflects with fixed low roughness; everything else is discarded by SSR before ray-marching (weight 0).
// No per-material puddles (that needs the material roughness attachment), no TRAA (SMAA stays).
import * as THREE from 'three/webgpu';
import { dot, float, getNormalFromDepth, getViewPosition, max, min, mix, rtt, smoothstep, step, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { noise11 as mx_noise_float } from './noiseTex';   // the same fields the road material reads (groundMaterials.ts)
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { ao as gtao } from 'three/addons/tsl/display/GTAONode.js';
import { ssrOptions } from './ssr';
import type { PlanarRoadReflector } from './roadReflections';

export interface DepthFxOpts {
  resScale?: number;
  quality?: number;
  maxDistance?: number;
  intensity?: number;
  withAo?: boolean;
  carPos?: THREE.Vector3;
  /** Optional real-time planar road reflection pass composited seamlessly where SSR misses/fades. */
  planar?: PlanarRoadReflector | null;
  planarIntensity?: number;
  /** Skip SSR raymarching + normals RTT when PlanarRoadReflector already covers wet-road reflections (ultra). */
  planarOnly?: boolean;
  /** Optional render-target options for the color-only hybrid reflection composite RTT (e.g. rg11b10ufloat). */
  colorRtOptions?: THREE.RenderTargetOptions;
}

export class DepthFx {
  /** beauty (HDR) with reflections (and subtle contact AO on 'max') applied */
  readonly color: THREE.Node<'vec4'>;
  /** live road wetness [0..1] modulating wet-road SSR/planar weight so dry daytime roads stay matte */
  readonly wetness = uniform(0.45);
  private normals: THREE.RTTNode | null = null;
  private reflRtt: THREE.RTTNode | null = null;
  private node: ReturnType<typeof ssr> | null = null;
  private aoNode: ReturnType<typeof gtao> | null = null;
  private resScale: number;

  constructor(scenePass: THREE.PassNode, camera: THREE.PerspectiveCamera, opts: DepthFxOpts = {}) {
    this.resScale = opts.resScale ?? 0.5;
    const opt = ssrOptions({
      resolution: this.resScale,
      quality: opts.quality ?? 0.16,
      maxDistance: opts.maxDistance ?? 55,
      intensity: opts.intensity ?? 0.62,
    });
    const beauty = scenePass.getTextureNode('output');
    const depth = scenePass.getTextureNode('depth');
    // Inside an RTT pass the built-in camera nodes are the quad's own camera: bind the GAME camera's matrices (the Matrix4
    // objects are updated in place by three, so the uniforms follow the camera).
    const projInv = uniform(camera.projectionMatrixInverse), viewM = uniform(camera.matrixWorldInverse), worldM = uniform(camera.matrixWorld);
    const carU = uniform(opts.carPos ?? new THREE.Vector3(0, -100, 0));
    const nRaw = getNormalFromDepth(uv(), depth as unknown as THREE.Node, projInv);   // view space
    const vPos = getViewPosition(uv(), depth as unknown as THREE.Node, projInv);
    const wPos = worldM.mul(vec4(vPos, 1.0)).xyz;
    const up = viewM.mul(vec4(0, 1, 0, 0)).xyz.normalize();   // world up, in view space
    // Exclude the player's car body (above road level near carPos) from road puddle ripples & normal flattening,
    // and specularly occlude wet-road SSR directly underneath the car's chassis footprint so the contact shadow stays dark.
    const cdx = wPos.x.sub(carU.x), cdz = wPos.z.sub(carU.z);
    const carDist2 = cdx.mul(cdx).add(cdz.mul(cdz));
    const nearCar = smoothstep(float(2.7 * 2.7), float(1.65 * 1.65), carDist2);
    const aboveRoad = smoothstep(carU.y.sub(0.32), carU.y.sub(0.12), wPos.y);
    const notCarBody = float(1).sub(nearCar.mul(aboveRoad));
    const underChassis = smoothstep(float(2.05 * 2.05), float(0.85 * 0.85), carDist2).mul(float(1).sub(aboveRoad));
    const roadSpecOcc = float(1).sub(underChassis.mul(0.88));
    const isUp = smoothstep(float(0.85), float(0.97), dot(nRaw, up).abs()).mul(notCarBody);
    // Reconstruct world-space rainwater puddle mask (matches groundMaterials.ts road puddles)
    const wp = vec2(wPos.x, wPos.z.negate());
    const pLo = mx_noise_float(wp.mul(0.068).add(vec2(3.1, 9.4))).mul(0.5).add(0.5);
    const pMid = mx_noise_float(wp.mul(0.19).add(vec2(5.3, 1.7))).mul(0.5).add(0.5);
    const pud = smoothstep(0.52, 0.70, pLo.mul(0.72).add(pMid.mul(0.28)));
    // Blend depth-derived normal with analytic world-up on horizontal road surfaces to eliminate depth-buffer quantization staircases
    const rippleX = mx_noise_float(wp.mul(3.2)).mul(0.008).mul(float(1).sub(pud.mul(0.7)));
    const n = mix(nRaw, up.add(vec3(rippleX, float(0), rippleX)).normalize(), isUp.mul(0.96)).normalize();
    const ndotv = dot(n, vPos.normalize().negate()).abs().clamp(0, 1);
    const fresnel = float(1).sub(ndotv).pow(2.4);
    const wetFilm = smoothstep(float(0.22), float(0.86), this.wetness);
    const wetWeight = mix(mix(float(0.015), float(0.22), fresnel), mix(float(0.48), float(0.92), fresnel), pud).mul(wetFilm);
    const wet = isUp.mul(wetWeight).mul(roadSpecOcc);

    if (opts.planarOnly && opts.planar && !opts.withAo) {
      // Single half-res color-only RTT pass: evaluates planar mirror reflection, puddle mask, Fresnel & under-chassis
      // occlusion once (skips 64-step SSR raymarch + separate normals RTT -> -2 passes & -3 ms on Intel Gen12-LP).
      const clip = opts.planar.viewProj.mul(vec4(wPos, 1.0));
      const invW = float(1).div(max(clip.w, float(0.001)));
      const ndc = clip.xy.mul(invW);
      const pUvRaw = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
      const pUv = pUvRaw.add(vec2(rippleX.mul(1.8), rippleX.mul(2.6)));
      const inBounds = step(float(0.005), pUv.x)
        .mul(step(pUv.x, float(0.995)))
        .mul(step(float(0.005), pUv.y))
        .mul(step(pUv.y, float(0.995)))
        .mul(step(float(0.05), clip.w));
      const pSample = opts.planar.textureNode.sample(pUv.clamp(0.002, 0.998)).rgb;
      const pLuma = dot(pSample, vec3(0.2126, 0.7152, 0.0722));
      const pSafe = pSample.mul(min(float(1), float(opt.maxLuminance).div(max(pLuma, float(0.001)))));
      const distFade = float(1).sub(smoothstep(float(45), float(180), vPos.z.negate()));
      const planarWeight = wet
        .mul(inBounds)
        .mul(distFade)
        .mul(opts.planar.enabled)
        .mul(float(opts.planarIntensity ?? 0.68));
      this.reflRtt = rtt(vec4(pSafe.mul(planarWeight), float(1)), null, null, opts.colorRtOptions ?? { type: THREE.HalfFloatType }) as unknown as THREE.RTTNode;
      this.color = (beauty as unknown as THREE.Node<'vec4'>).add(this.reflRtt.rgb as unknown as THREE.Node<'vec3'>) as unknown as THREE.Node<'vec4'>;
      return;
    }

    this.normals = rtt(vec4(n, wet), null, null, { type: THREE.HalfFloatType }) as unknown as THREE.RTTNode;
    this.node = ssr(beauty, depth, this.normals as unknown as THREE.Node<'vec3'>,
      { metalnessNode: (this.normals as unknown as { a: THREE.Node<'float'> }).a, roughnessNode: float(0.18), camera, binaryRefine: opt.binaryRefine });
    this.node.screenEdgeFadeBlack = true;
    const raw = this.node as unknown as { _blurredTextureNode: unknown; _textureNode: unknown; _blurRenderTarget: THREE.RenderTarget };
    raw._blurredTextureNode = raw._textureNode;
    raw._blurRenderTarget.texture.mipmaps.length = 0;
    this.node.resolutionScale = opt.resolution;
    this.node.quality.value = opt.quality;
    this.node.maxDistance.value = opt.maxDistance;
    this.node.thickness.value = opt.thickness;
    this.node.intensity.value = opt.intensity;
    this.node.maxLuminance.value = opt.maxLuminance;
    this.node.screenEdgeFade.value = opt.edgeFade;

    let base: THREE.Node<'vec4'> = beauty as unknown as THREE.Node<'vec4'>;
    if (opts.withAo) {
      const ao = gtao(depth, this.normals as unknown as THREE.Node, camera);
      ao.resolutionScale = 0.5;
      ao.useTemporalFiltering = false;
      ao.samples.value = 8;
      ao.radius.value = 0.45;
      ao.thickness.value = 1.2;
      ao.scale.value = 0.75;
      this.aoNode = ao;
      const a = ao.getTextureNode();
      const luma = dot(beauty.rgb, vec3(0.2126, 0.7152, 0.0722));
      const k = smoothstep(0.4, 2.2, luma).oneMinus().mul(0.38);
      base = beauty.mul(mix(1, a.r, k)) as unknown as THREE.Node<'vec4'>;
    }
    let refl: THREE.Node<'vec3'> = this.node.rgb as unknown as THREE.Node<'vec3'>;
    if (opts.planar) {
      // Hybrid real-time Planar + SSR road reflections:
      // SSR gives crisp near-field contact reflections; Planar fills off-screen towers, neon signs & overhead lamps.
      const clip = opts.planar.viewProj.mul(vec4(wPos, 1.0));
      const invW = float(1).div(max(clip.w, float(0.001)));
      const ndc = clip.xy.mul(invW);
      // WebGPU texture V=0 is top edge; NDC y=+1 is top edge
      const pUvRaw = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
      const distort = vec2(rippleX.mul(1.8), rippleX.mul(2.6));
      const pUv = pUvRaw.add(distort);
      const inBounds = step(float(0.005), pUv.x)
        .mul(step(pUv.x, float(0.995)))
        .mul(step(float(0.005), pUv.y))
        .mul(step(pUv.y, float(0.995)))
        .mul(step(float(0.05), clip.w));
      const pSample = opts.planar.textureNode.sample(pUv.clamp(0.002, 0.998)).rgb;
      // Clamp specular fireflies matching SSR's maxLuminance cap
      const pLuma = dot(pSample, vec3(0.2126, 0.7152, 0.0722));
      const pSafe = pSample.mul(min(float(1), float(opt.maxLuminance).div(max(pLuma, float(0.001)))));
      // Distance attenuation so very far horizon reflections blend gently into fog
      const distFade = float(1).sub(smoothstep(float(45), float(180), vPos.z.negate()));
      const ssrHit = (this.node.a as unknown as THREE.Node<'float'>).clamp(0, 1);
      // `wet` as already rendered into the normals target's alpha (the SSR weight; same resolution as the SSR term it
      // complements). Re-evaluating the node here would redo the depth-normal reconstruction (9 depth loads + view
      // positions), the up test and the fresnel per pixel in the full-resolution tone-map pass and in bloom's high pass.
      const wetRendered = (this.normals as unknown as { a: THREE.Node<'float'> }).a;
      const planarWeight = wetRendered
        .mul(inBounds)
        .mul(distFade)
        .mul(float(1).sub(ssrHit.mul(0.68)))
        .mul(opts.planar.enabled)
        .mul(float(opts.planarIntensity ?? 0.52));
      refl = refl.add(pSafe.mul(planarWeight)) as unknown as THREE.Node<'vec3'>;
      // Render the hybrid SSR + Planar reflection composite ONCE into a half-res RTT instead of re-evaluating
      // depth reconstruction, 3x noise, and planar sampling twice at full resolution (toneGrade + bloom high-pass).
      this.reflRtt = rtt(vec4(refl, float(1)), null, null, opts.colorRtOptions ?? { type: THREE.HalfFloatType }) as unknown as THREE.RTTNode;
      refl = this.reflRtt.rgb as unknown as THREE.Node<'vec3'>;
    }
    this.color = base.add(refl) as unknown as THREE.Node<'vec4'>;
  }

  setScale(s: number) {
    this.normals?.setResolutionScale(this.resScale * s);
    this.reflRtt?.setResolutionScale(this.resScale * s);
    if (this.node) this.node.resolutionScale = this.resScale * s;
    if (this.aoNode) this.aoNode.resolutionScale = 0.5 * s;
  }
}
