import * as THREE from 'three';
import { DISPLAY } from './palette';

/**
 * 板下柔和接触阴影：canvas 径向渐变贴图 + 一个水平面片（1 个 draw call）。
 * 沙盘悬空时，只靠这一层软阴影和奶油色背景拉开层次，不使用硬投影。
 */

export interface ContactShadowOptions {
  /** 面片边长（米） */
  size: number;
  /** 面片高程（米），应低于板底 */
  y: number;
  opacity?: number;
}

export interface ContactShadow {
  mesh: THREE.Mesh;
  dispose(): void;
}

/** 径向渐变 + 轻微椭圆压扁，模拟沙盘底部的软投影 */
export function createContactShadowTexture(size = 256): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const gradient = ctx.createRadialGradient(
      size * 0.5,
      size * 0.54,
      size * 0.06,
      size * 0.5,
      size * 0.5,
      size * 0.48,
    );
    gradient.addColorStop(0, DISPLAY.contactShadow);
    gradient.addColorStop(0.42, 'rgba(92, 74, 52, 0.32)');
    gradient.addColorStop(0.72, 'rgba(92, 74, 52, 0.12)');
    gradient.addColorStop(1, 'rgba(92, 74, 52, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function createContactShadow(options: ContactShadowOptions): ContactShadow {
  const texture = createContactShadowTexture();
  const geometry = new THREE.PlaneGeometry(options.size, options.size);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    opacity: options.opacity ?? 0.9,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'display-contact-shadow';
  mesh.position.y = options.y;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.renderOrder = 1;
  return {
    mesh,
    dispose(): void {
      geometry.dispose();
      material.dispose();
      texture.dispose();
    },
  };
}
