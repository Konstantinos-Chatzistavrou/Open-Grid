// Photorealistic 2048x2048 CanvasTexture atlas for Times Square LED megascreens & NYC storefront signage.
// Thin Three.js wrapper over the zero-Three.js Canvas2D generator in signAtlasCanvas.ts.
import * as THREE from 'three/webgpu';
import { renderSignAtlasCanvas, setSignCity as setSignCityBase } from './signAtlasCanvas';

let cachedAtlas: THREE.CanvasTexture | null = null;

/** The city whose names the signs carry; call before getSignAtlasTexture(). */
export function setSignCity(id: string) {
  setSignCityBase(id);
  cachedAtlas = null;
}

export function getSignAtlasTexture(): THREE.CanvasTexture {
  if (cachedAtlas) return cachedAtlas;
  const canvas = renderSignAtlasCanvas();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  cachedAtlas = tex;
  return tex;
}
