import * as THREE from "three";
import type { MapDef } from "@last-stop/shared";

// Elliptical Gaussian footprints share one instanced draw. Depth testing keeps
// them behind walls, and the surface offset clears the raised walkway floors.
export class ContactShadows {
  private readonly pose = new THREE.Object3D();
  readonly mesh = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: `
        varying vec2 delta;
        void main() {
          delta = (uv - 0.5) * 6.0;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying vec2 delta;
        void main() {
          float density = exp(-0.5 * dot(delta, delta));
          gl_FragColor = vec4(0.002, 0.004, 0.009, 0.68 * density);
        }`,
    }), 512,
  );

  constructor() {
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.renderOrder = 1;
  }

  begin(map: MapDef): void {
    this.mesh.count = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    for (const prop of map.props) {
      this.add(prop.x, prop.z, prop.w, prop.d, prop.rot ?? 0);
    }
  }

  add(x: number, z: number, width: number, depth: number, yaw = 0): void {
    if (this.mesh.count >= this.mesh.instanceMatrix.count) return;
    this.pose.position.set(x, 0.085, z);
    this.pose.rotation.set(-Math.PI / 2, yaw, 0, "YXZ");
    this.pose.scale.set(width * 2.15, depth * 2.15, 1);
    this.pose.updateMatrix();
    this.mesh.setMatrixAt(this.mesh.count++, this.pose.matrix);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
