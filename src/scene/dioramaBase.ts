import * as THREE from 'three';
import { DIORAMA, PALETTE } from './palette';

/**
 * 4×4km 边界的圆角矩形厚板。
 *
 * - 顶面（apron）从地形方边界（±2000m）平接到圆角外沿（±2100m，R=200m），
 *   内侧顶点高程直接采样地形，和地形网格共享同一条边界线，所以顶面与地形之间没有缝；
 * - 侧壁从顶面外沿垂直向下挤出到 BASE_Y，顶边复用同一批顶点，顶面与侧壁之间也没有缝；
 * - 侧壁在 shader 里按世界高度做水平地质层条纹，顶部 6m 混到地形绿，避免硬切。
 */

export interface DioramaBase {
  group: THREE.Group;
  dispose(): void;
}

/** 圆角矩形采样点（场景坐标 x=东，z=南） */
export function roundedRectPath(
  half: number,
  radius: number,
  sideSegments = 26,
  cornerSegments = 10,
): { x: number; z: number }[] {
  const h = Math.max(0, half - radius);
  const points: { x: number; z: number }[] = [];
  const push = (x: number, z: number): void => {
    points.push({ x, z });
  };

  for (let i = 0; i <= sideSegments; i += 1) push(half, -h + (2 * h * i) / sideSegments);
  for (let i = 1; i <= cornerSegments; i += 1) {
    const a = -Math.PI / 2 + (Math.PI / 2) * (i / cornerSegments);
    push(h + radius * Math.cos(a), h + radius * Math.sin(a));
  }
  for (let i = 1; i <= sideSegments; i += 1) push(h - (2 * h * i) / sideSegments, half);
  for (let i = 1; i <= cornerSegments; i += 1) {
    const a = (Math.PI / 2) * (i / cornerSegments);
    push(-h + radius * Math.cos(a), h + radius * Math.sin(a));
  }
  for (let i = 1; i <= sideSegments; i += 1) push(-half, h - (2 * h * i) / sideSegments);
  for (let i = 1; i <= cornerSegments; i += 1) {
    const a = Math.PI / 2 + (Math.PI / 2) * (i / cornerSegments);
    push(-h + radius * Math.cos(a), -h + radius * Math.sin(a));
  }
  for (let i = 1; i <= sideSegments; i += 1) push(-h + (2 * h * i) / sideSegments, -half);
  for (let i = 1; i <= cornerSegments; i += 1) {
    const a = Math.PI + (Math.PI / 2) * (i / cornerSegments);
    push(h + radius * Math.cos(a), -h + radius * Math.sin(a));
  }

  return points;
}

function clampToTerrain(value: number): number {
  return Math.max(-DIORAMA.halfExtent, Math.min(DIORAMA.halfExtent, value));
}

/** 顶面：内侧贴地、外侧与侧壁共边 */
function buildApron(
  outer: readonly { x: number; z: number }[],
  heightAt: (x: number, z: number) => number,
): { geometry: THREE.BufferGeometry; tops: { x: number; y: number; z: number }[] } {
  const count = outer.length;
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tops: { x: number; y: number; z: number }[] = [];

  const inner = outer.map((point) => {
    const x = clampToTerrain(point.x);
    const z = clampToTerrain(point.z);
    return { x, z, y: heightAt(x, z) };
  });

  // 顶点布局：0..n-1 内侧点，n..2n-1 外侧点
  for (const point of inner) {
    positions.push(point.x, point.y, point.z);
    normals.push(0, 1, 0);
    colors.push(1, 1, 1, 1);
  }
  for (let i = 0; i < count; i += 1) {
    // 板沿比地形边界低一点：从上方看得到一圈台面，侧壁不会只露出一条线
    const y = inner[i].y - DIORAMA.apronDrop;
    positions.push(outer[i].x, y, outer[i].z);
    normals.push(0, 1, 0);
    colors.push(1, 1, 1, 1);
    tops.push({ x: outer[i].x, y, z: outer[i].z });
  }

  for (let i = 0; i < count; i += 1) {
    const j = (i + 1) % count;
    const iInner = i;
    const jInner = j;
    const iOuter = count + i;
    const jOuter = count + j;

    // 用叉积判断绕序，保证法线朝上
    const ax = inner[j].x - inner[i].x;
    const az = inner[j].z - inner[i].z;
    const bx = outer[i].x - inner[i].x;
    const bz = outer[i].z - inner[i].z;
    const crossY = az * bx - ax * bz;

    if (crossY >= 0) {
      indices.push(iInner, jInner, iOuter, jInner, jOuter, iOuter);
    } else {
      indices.push(iInner, iOuter, jInner, jInner, iOuter, jOuter);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  geometry.setIndex(indices);

  return { geometry, tops };
}

/** 侧壁：顶边与顶面外沿共点，向下挤出 */
function buildWall(
  tops: readonly { x: number; y: number; z: number }[],
): THREE.BufferGeometry {
  const count = tops.length;
  const positions: number[] = [];
  const normals: number[] = [];
  const depths: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const top = tops[i];
    const outward = new THREE.Vector2(top.x, top.z).normalize();
    positions.push(top.x, top.y, top.z);
    normals.push(outward.x, 0, outward.y);
    depths.push(0);

    positions.push(top.x, DIORAMA.baseY, top.z);
    normals.push(outward.x, 0, outward.y);
    depths.push(1);
  }

  for (let i = 0; i < count; i += 1) {
    const j = (i + 1) % count;
    const topI = i * 2;
    const bottomI = i * 2 + 1;
    const topJ = j * 2;
    const bottomJ = j * 2 + 1;
    indices.push(topI, bottomI, topJ, topJ, bottomI, bottomJ);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('aDepth01', new THREE.Float32BufferAttribute(depths, 1));
  geometry.setIndex(indices);
  return geometry;
}

/** 侧壁材质：水平地质层条纹 + 顶部向地形绿过渡 */
function createWallMaterial(): THREE.MeshStandardMaterial {
  const uniforms: Record<string, THREE.IUniform> = {
    uRockA: { value: new THREE.Color(PALETTE.rockA) },
    uRockB: { value: new THREE.Color(PALETTE.rockB) },
    uWallTop: { value: new THREE.Color(PALETTE.wallTop) },
    uStrataSpacing: { value: DIORAMA.strataSpacing },
    uTopBlendMeters: { value: DIORAMA.topBlendMeters },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.95,
    metalness: 0,
    side: THREE.DoubleSide,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aDepth01;
varying vec3 vWallWorld;
varying float vWallDepth;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
  vec4 wallWorld = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    wallWorld = instanceMatrix * wallWorld;
  #endif
  vWallWorld = ( modelMatrix * wallWorld ).xyz;
  vWallDepth = aDepth01;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWallWorld;
varying float vWallDepth;
uniform vec3 uRockA;
uniform vec3 uRockB;
uniform vec3 uWallTop;
uniform float uStrataSpacing;
uniform float uTopBlendMeters;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  // 水平地质层：世界高度驱动，横向轻微起伏，避免机械直线
  float wobble = sin( vWallWorld.x * 0.012 ) * 0.8 + cos( vWallWorld.z * 0.009 ) * 0.8;
  float layer = sin( ( vWallWorld.y / uStrataSpacing + wobble ) * 3.14159 );
  vec3 rock = mix( uRockA, uRockB, smoothstep( -1.0, 1.0, layer ) );
  // 细纹理
  float grain = sin( vWallWorld.y * 0.9 + vWallWorld.x * 0.05 ) * 0.5 + 0.5;
  rock *= 0.93 + 0.07 * grain;
  // 顶部过渡到地形绿，接缝不硬切
  float topBlend = 1.0 - smoothstep( 0.0, 0.035, vWallDepth );
  rock = mix( rock, uWallTop, topBlend );
  diffuseColor.rgb *= rock;
}`,
      );
  };
  material.customProgramCacheKey = () => 'wall-strata-v1';

  return material;
}

export function createDioramaBase(
  heightAt: (x: number, z: number) => number,
  apronMaterial: THREE.Material,
): DioramaBase {
  const group = new THREE.Group();
  group.name = 'diorama-base';

  const outer = roundedRectPath(DIORAMA.outerHalfExtent, DIORAMA.cornerRadius);
  const { geometry: apronGeometry, tops } = buildApron(outer, heightAt);
  const apron = new THREE.Mesh(apronGeometry, apronMaterial);
  apron.receiveShadow = true;
  apron.matrixAutoUpdate = false;
  group.add(apron);

  const wallGeometry = buildWall(tops);
  const wallMaterial = createWallMaterial();
  const wall = new THREE.Mesh(wallGeometry, wallMaterial);
  wall.matrixAutoUpdate = false;
  group.add(wall);

  return {
    group,
    dispose(): void {
      apronGeometry.dispose();
      wallGeometry.dispose();
      wallMaterial.dispose();
    },
  };
}
