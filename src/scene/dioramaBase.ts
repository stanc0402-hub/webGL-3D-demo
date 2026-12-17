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
  // 东南角：0 → 90°，与东边终点 (half, h) 连续
  for (let i = 1; i <= cornerSegments; i += 1) {
    const a = (Math.PI / 2) * (i / cornerSegments);
    push(h + radius * Math.cos(a), h + radius * Math.sin(a));
  }
  for (let i = 1; i <= sideSegments; i += 1) push(h - (2 * h * i) / sideSegments, half);
  // 西南角：90 → 180°
  for (let i = 1; i <= cornerSegments; i += 1) {
    const a = Math.PI / 2 + (Math.PI / 2) * (i / cornerSegments);
    push(-h + radius * Math.cos(a), h + radius * Math.sin(a));
  }
  for (let i = 1; i <= sideSegments; i += 1) push(-half, h - (2 * h * i) / sideSegments);
  // 西北角：180 → 270°
  for (let i = 1; i <= cornerSegments; i += 1) {
    const a = Math.PI + (Math.PI / 2) * (i / cornerSegments);
    push(-h + radius * Math.cos(a), -h + radius * Math.sin(a));
  }
  for (let i = 1; i <= sideSegments; i += 1) push(-h + (2 * h * i) / sideSegments, -half);
  // 东北角：270 → 360°
  for (let i = 1; i <= cornerSegments; i += 1) {
    const a = Math.PI * 1.5 + (Math.PI / 2) * (i / cornerSegments);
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

/** 侧壁材质：草皮 / 棕色土层 / 深色岩层三层水平条纹，顶部向地形绿过渡 */
function createWallMaterial(): THREE.MeshBasicMaterial {
  const uniforms: Record<string, THREE.IUniform> = {
    uStrataGrass: { value: new THREE.Color(PALETTE.strataGrass) },
    uStrataSoil: { value: new THREE.Color(PALETTE.strataSoil) },
    uStrataSoilDeep: { value: new THREE.Color(PALETTE.strataSoilDeep) },
    uStrataRock: { value: new THREE.Color(PALETTE.strataRock) },
    uStrataRockDeep: { value: new THREE.Color(PALETTE.strataRockDeep) },
    uWallTop: { value: new THREE.Color(PALETTE.wallTop) },
    /** 草皮 / 土层 / 岩层分界（侧壁深度归一化，0 = 顶边） */
    uGrassBottom: { value: 0.05 },
    uSoilBottom: { value: 0.34 },
    uTopBlendMeters: { value: DIORAMA.topBlendMeters },
  };

  // 侧壁用无光照材质：三层地质色按调色板原样呈现，插画感更强（不吃方向光 / 阴影）
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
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
uniform vec3 uStrataGrass;
uniform vec3 uStrataSoil;
uniform vec3 uStrataSoilDeep;
uniform vec3 uStrataRock;
uniform vec3 uStrataRockDeep;
uniform vec3 uWallTop;
uniform float uGrassBottom;
uniform float uSoilBottom;
uniform float uTopBlendMeters;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  // 三层层理沿侧壁深度方向，横向轻微起伏，避免机械直线
  float wobble = sin( vWallWorld.x * 0.016 ) * 0.006 + cos( vWallWorld.z * 0.012 ) * 0.005;
  float d = clamp( vWallDepth + wobble, 0.0, 1.0 );
  // 越深越暗的岩层
  vec3 rock = mix( uStrataRock, uStrataRockDeep, smoothstep( uSoilBottom, 0.92, d ) );
  // 棕色土层（越往下略深）
  vec3 soil = mix( uStrataSoil, uStrataSoilDeep, smoothstep( uGrassBottom, uSoilBottom, d ) );
  vec3 strata = mix( rock, soil, 1.0 - smoothstep( uSoilBottom - 0.05, uSoilBottom + 0.02, d ) );
  // 顶部草皮：约 5% 板厚，跟着板沿轮廓走
  strata = mix( strata, uStrataGrass, 1.0 - smoothstep( uGrassBottom - 0.012, uGrassBottom + 0.006, d ) );
  // 细粒纹理
  float grain = sin( vWallWorld.y * 1.7 + vWallWorld.x * 0.03 ) * 0.5 + 0.5;
  strata *= 0.94 + 0.06 * grain;
  // 与顶面相接处过渡到地形绿，接缝不硬切
  float topBlend = 1.0 - smoothstep( 0.0, 0.03, vWallDepth );
  strata = mix( strata, uWallTop, topBlend );
  diffuseColor.rgb *= strata;
}`,
      );
  };
  material.customProgramCacheKey = () => 'wall-strata-v2';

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
