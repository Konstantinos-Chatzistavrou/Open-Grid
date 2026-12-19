// 1:1 Real-World Iconic City Hero Landmarks (CC-BY 4.0 Meshopt+KTX2 GLBs).
// Loads ONLY the landmark(s) belonging to the active city at their verified GPS coordinates from cities.ts.
// Placed on Layer 0 so wet rain asphalt reflects iconic silhouettes (Eiffel Tower, Big Ben, Empire State, Shinjuku Tower).
import * as THREE from 'three/webgpu';
import { loadGLTF } from '../loaders';
import { pubUrl } from '../../assetBase';

interface LandmarkSpec {
  id: string;
  name: string;
  /** Game-frame coordinates (x east, y north -> Three.js x, z = -y) matching cities.ts */
  x: number;
  y: number;
  /** Real-world architectural height in metres */
  heightM: number;
  yaw?: number;
}

const CITY_LANDMARKS: Record<string, LandmarkSpec[]> = {
  paris: [
    { id: 'landmark_eiffel_tower', name: 'Eiffel Tower', x: -1955, y: -802, heightM: 324, yaw: 0.42 },
  ],
  london: [
    { id: 'landmark_big_ben', name: 'Big Ben / Elizabeth Tower', x: 243, y: -813, heightM: 96, yaw: 0.12 },
  ],
  nyc: [
    { id: 'landmark_empire_state', name: 'Empire State Building', x: -17, y: -1069, heightM: 381, yaw: (29 * Math.PI) / 180 },
  ],
  tokyo: [
    { id: 'landmark_shinjuku_tower', name: 'Shinjuku Park Tower', x: -796, y: 3351, heightM: 235, yaw: 0 },
  ],
};

export class CityLandmarks {
  readonly root = new THREE.Group();
  private disposed = false;

  constructor(
    parent: THREE.Object3D,
    cityId: string,
    heightAt?: ((x: number, z: number) => number) | null,
  ) {
    this.root.name = `city_landmarks_${cityId}`;
    this.root.matrixAutoUpdate = false;
    parent.add(this.root);

    const specs = CITY_LANDMARKS[cityId];
    if (!specs?.length) return;

    for (const spec of specs) {
      const url = pubUrl(`/assets/kit/models/${spec.id}/model.glb`);
      void loadGLTF(url)
        .then((gltf) => {
          if (this.disposed) return;
          const obj = gltf.scene;
          obj.name = spec.name;
          obj.updateMatrixWorld(true);
          const bb = new THREE.Box3().setFromObject(obj);
          const sz = new THREE.Vector3();
          const ctr = new THREE.Vector3();
          bb.getSize(sz);
          bb.getCenter(ctr);
          if (sz.y < 0.05) return;

          const sc = spec.heightM / sz.y;
          const wrap = new THREE.Group();
          wrap.name = `landmark_${spec.id}`;
          obj.scale.setScalar(sc);
          obj.position.set(-ctr.x * sc, -bb.min.y * sc, -ctr.z * sc);
          obj.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            m.castShadow = false;
            m.receiveShadow = false;
            m.frustumCulled = true;
            // Layer 0 so skyscrapers/landmarks reflect crisply in wet streets and sky mirror
            m.layers.set(0);
          });
          wrap.add(obj);
          const groundY = heightAt ? heightAt(spec.x, -spec.y) : 0;
          wrap.position.set(spec.x, groundY - 0.5, -spec.y);
          wrap.rotation.y = spec.yaw ?? 0;
          wrap.updateMatrix();
          wrap.matrixAutoUpdate = false;
          this.root.add(wrap);
        })
        .catch(() => {});
    }
  }

  dispose() {
    this.disposed = true;
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.root.removeFromParent();
  }
}
