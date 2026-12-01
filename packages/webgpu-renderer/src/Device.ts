/**
 * Device.ts — WebGPU bootstrap for the Open-Grid standalone renderer.
 *
 * Adapter metadata is read from the synchronous `adapter.info` (never the removed
 * `requestAdapterInfo()`), and optional features are probed and requested only when supported.
 */

export interface GpuInfo {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
  isFallbackAdapter: boolean;
  /** null when the adapter does not report subgroup sizes (no `subgroups` feature). */
  subgroupMinSize: number | null;
  subgroupMaxSize: number | null;
}

export interface FeatureFlags {
  shaderF16: boolean;
  subgroups: boolean;
  timestampQuery: boolean;
  textureCompressionBC: boolean;
  bgra8unormStorage: boolean;
  rg11b10ufloatRenderable: boolean;
}

export interface WebGPUContext {
  adapter: GPUAdapter;
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  features: FeatureFlags;
  gpuInfo: GpuInfo;
  /** Latest uncaptured validation / OOM / device-lost message, or null. */
  getLastError: () => string | null;
}

/** Shape of `adapter.info` including newer members that older typings may lack. */
interface ExtendedAdapterInfo {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
  isFallbackAdapter?: boolean;
  subgroupMinSize?: number;
  subgroupMaxSize?: number;
}

const OPTIONAL_FEATURES: ReadonlyArray<{ name: string; key: keyof FeatureFlags }> = [
  { name: 'shader-f16', key: 'shaderF16' },
  { name: 'subgroups', key: 'subgroups' },
  { name: 'timestamp-query', key: 'timestampQuery' },
  { name: 'texture-compression-bc', key: 'textureCompressionBC' },
  { name: 'bgra8unorm-storage', key: 'bgra8unormStorage' },
  { name: 'rg11b10ufloat-renderable', key: 'rg11b10ufloatRenderable' },
];

function readGpuInfo(adapter: GPUAdapter): GpuInfo {
  const info = (adapter as unknown as { info?: ExtendedAdapterInfo }).info;
  const legacyFallback = (adapter as unknown as { isFallbackAdapter?: boolean }).isFallbackAdapter;
  const positive = (n: number | undefined): number | null =>
    typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
  return {
    vendor: info?.vendor || 'unknown',
    architecture: info?.architecture || 'unknown',
    device: info?.device || '',
    description: info?.description || '',
    isFallbackAdapter: info?.isFallbackAdapter ?? legacyFallback ?? false,
    subgroupMinSize: positive(info?.subgroupMinSize),
    subgroupMaxSize: positive(info?.subgroupMaxSize),
  };
}

export async function initWebGPU(canvas: HTMLCanvasElement): Promise<WebGPUContext> {
  if (!('gpu' in navigator) || !navigator.gpu) {
    throw new Error(
      'WebGPU is not available in this browser. Use a recent Chrome/Edge (113+), Safari 26+ or Firefox with WebGPU enabled, over HTTPS or localhost.',
    );
  }

  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    throw new Error('No suitable WebGPU adapter was found (navigator.gpu.requestAdapter() returned null).');
  }

  const features: FeatureFlags = {
    shaderF16: false,
    subgroups: false,
    timestampQuery: false,
    textureCompressionBC: false,
    bgra8unormStorage: false,
    rg11b10ufloatRenderable: false,
  };
  const requiredFeatures: string[] = [];
  for (const { name, key } of OPTIONAL_FEATURES) {
    if (adapter.features.has(name)) {
      requiredFeatures.push(name);
      features[key] = true;
    }
  }

  // Safely request higher storage/buffer limits (clamped to adapter.limits and 512 MB) so multi-car packs
  // of 320k-triangle `.ogmesh` v2 models never hit the 128 MB default storage binding cap.
  const MAX_TARGET_BYTES = 512 * 1024 * 1024;
  const requiredLimits: Record<string, number> = {};
  const lim = adapter.limits;
  if (typeof lim.maxStorageBufferBindingSize === 'number' && lim.maxStorageBufferBindingSize > 128 * 1024 * 1024) {
    requiredLimits.maxStorageBufferBindingSize = Math.min(MAX_TARGET_BYTES, lim.maxStorageBufferBindingSize);
  }
  if (typeof lim.maxBufferSize === 'number' && lim.maxBufferSize > 256 * 1024 * 1024) {
    requiredLimits.maxBufferSize = Math.min(MAX_TARGET_BYTES, lim.maxBufferSize);
  }

  const device = await adapter.requestDevice({
    label: 'open-grid-webgpu-device',
    requiredFeatures: requiredFeatures as GPUFeatureName[],
    requiredLimits: Object.keys(requiredLimits).length > 0 ? requiredLimits : undefined,
  });

  let lastError: string | null = null;
  device.addEventListener('uncapturederror', (event: Event) => {
    const err = (event as GPUUncapturedErrorEvent).error;
    lastError = `${err.constructor.name}: ${err.message}`;
    console.error('[WebGPU uncaptured error]', err);
  });
  void device.lost.then((info) => {
    lastError = `Device lost (${info.reason}): ${info.message}`;
    console.error('[WebGPU device lost]', info);
  });

  const context = canvas.getContext('webgpu');
  if (!context) {
    throw new Error('canvas.getContext("webgpu") returned null.');
  }
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  return {
    adapter,
    device,
    context,
    format,
    features,
    gpuInfo: readGpuInfo(adapter),
    getLastError: () => lastError,
  };
}
