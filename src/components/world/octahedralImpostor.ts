import * as THREE from 'three';

/**
 * Pure Hemi-Octahedral Impostor encoding/decoding & runtime offscreen atlas baker
 * (Ryan Brucks / Fortnite / GTA technique for mobile WebGL2 open-world forests).
 *
 * Covers the full upper hemisphere (360° azimuth + zenith 90° top-down view) so
 * distant trees never flatten when the player walks on hills or flies overhead.
 */

export interface ImpostorAtlasResult {
  albedoTarget: THREE.WebGLRenderTarget;
  normalTarget: THREE.WebGLRenderTarget;
  gridSize: number;
  atlasRes: number;
  paddingPx: number;
  captureRadius: number;
  centerY: number;
  dispose: () => void;
}

/**
 * Maps normalized hemi-octahedral grid coordinates (u, v) in [0, 1]^2
 * to a unit direction vector on the upper hemisphere (y >= 0).
 */
export function hemiOctGridToDir(u: number, v: number): [number, number, number] {
  const ox = u * 2.0 - 1.0;
  const oz = v * 2.0 - 1.0;
  const nx = (ox + oz) * 0.5;
  const nz = (ox - oz) * 0.5;
  const ny = 1.0 - Math.abs(nx) - Math.abs(nz);
  const len = Math.hypot(nx, ny, nz) || 1.0;
  return [nx / len, Math.max(0.0, ny) / len, nz / len];
}

/**
 * Inverse mapping: projects an upper-hemisphere direction (dx, dy >= 0, dz)
 * onto normalized hemi-octahedral grid coordinates (u, v) in [0, 1]^2.
 */
export function dirToHemiOctGrid(dx: number, dy: number, dz: number): [number, number] {
  const py = Math.max(0.0, dy);
  const l1 = Math.abs(dx) + py + Math.abs(dz) || 1.0;
  const sx = dx / l1;
  const sz = dz / l1;
  const ox = sx + sz;
  const oz = sx - sz;
  return [
    Math.min(1.0, Math.max(0.0, ox * 0.5 + 0.5)),
    Math.min(1.0, Math.max(0.0, oz * 0.5 + 0.5)),
  ];
}

/**
 * Computes the 3 grid cell indices and barycentric weights blending a
 * continuous hemi-octahedral coordinate inside a `gridSize x gridSize` atlas.
 */
export function sampleHemiOctBarycentric(
  u: number,
  v: number,
  gridSize: number,
): {
  c0: [number, number];
  c1: [number, number];
  c2: [number, number];
  w0: number;
  w1: number;
  w2: number;
} {
  const maxIdx = gridSize - 1;
  const fu = Math.min(maxIdx, Math.max(0, u * maxIdx));
  const fv = Math.min(maxIdx, Math.max(0, v * maxIdx));
  const ix = Math.min(maxIdx - 1, Math.floor(fu));
  const iy = Math.min(maxIdx - 1, Math.floor(fv));
  const fx = fu - ix;
  const fy = fv - iy;

  if (fx + fy <= 1.0) {
    return {
      c0: [ix, iy],
      c1: [ix + 1, iy],
      c2: [ix, iy + 1],
      w0: 1.0 - fx - fy,
      w1: fx,
      w2: fy,
    };
  }
  return {
    c0: [ix + 1, iy + 1],
    c1: [ix, iy + 1],
    c2: [ix + 1, iy],
    w0: fx + fy - 1.0,
    w1: 1.0 - fx,
    w2: 1.0 - fy,
  };
}

/**
 * Encodes a clean unlit albedo+alpha shader material or world-normal RGB override
 * strictly for offscreen impostor baking (zero tone mapping distortion).
 */
function createBakeAlbedoMaterial(part: BakeImpostorPart): THREE.ShaderMaterial {
  const hasMap = Boolean(part.map);
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(part.albedoHex) },
      uShadeBottom: { value: part.shadeBottom ?? 0.62 },
      uHasMap: { value: hasMap ? 1.0 : 0.0 },
      uIsSrgb: { value: part.isSrgb ? 1.0 : 0.0 },
      uMap: { value: part.map ?? null },
      uAlphaTest: { value: part.alphaTest ?? 0.44 },
      uUseCrownAo: { value: part.useCrownAo ? 1.0 : 0.0 },
    },
    side: part.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform float uUseCrownAo;
      attribute vec3 aCrownData;
      varying vec3 vNormalW;
      varying float vLocalY;
      varying vec2 vUv;
      varying float vCrownAo;
      void main() {
        vLocalY = position.y;
        vUv = uv;
        vCrownAo = uUseCrownAo > 0.5 ? aCrownData.x : 1.0;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uShadeBottom;
      uniform float uHasMap;
      uniform float uIsSrgb;
      uniform sampler2D uMap;
      uniform float uAlphaTest;
      uniform float uUseCrownAo;
      varying vec3 vNormalW;
      varying float vLocalY;
      varying vec2 vUv;
      varying float vCrownAo;
      void main() {
        vec3 baseCol = uColor;
        if (uHasMap > 0.5) {
          vec4 tex = texture2D(uMap, vUv);
          if (tex.a < uAlphaTest) discard;
          // Decode sRGB canvas texture to linear only when GPU texture colorSpace is NoColorSpace
          vec3 mapCol = uIsSrgb > 0.5 ? tex.rgb : pow(max(tex.rgb, vec3(0.0)), vec3(2.2));
          baseCol *= mapCol;
        }
        // Subtle baked ambient occlusion (sun direction stays 100% dynamic!)
        float ao = uUseCrownAo > 0.5
          ? mix(uShadeBottom, 1.0, clamp(vCrownAo, 0.0, 1.0))
          : mix(uShadeBottom, 1.0, smoothstep(0.0, 5.5, vLocalY));
        gl_FragColor = vec4(baseCol * ao, 1.0);
      }
    `,
  });
}

function createBakeNormalMaterial(part: BakeImpostorPart): THREE.ShaderMaterial {
  const hasMap = Boolean(part.map);
  return new THREE.ShaderMaterial({
    uniforms: {
      uHasMap: { value: hasMap ? 1.0 : 0.0 },
      uMap: { value: part.map ?? null },
      uAlphaTest: { value: part.alphaTest ?? 0.44 },
    },
    side: part.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec3 vNormalW;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uHasMap;
      uniform sampler2D uMap;
      uniform float uAlphaTest;
      varying vec3 vNormalW;
      varying vec2 vUv;
      void main() {
        if (uHasMap > 0.5) {
          vec4 tex = texture2D(uMap, vUv);
          if (tex.a < uAlphaTest) discard;
        }
        // Preserve transferred outward crown normals for DoubleSide foliage cards (no gl_FrontFacing flip)
        vec3 n = normalize(vNormalW) * 0.5 + 0.5;
        gl_FragColor = vec4(n, 1.0);
      }
    `,
  });
}

export interface BakeImpostorPart {
  geometry: THREE.BufferGeometry;
  albedoHex: number;
  shadeBottom?: number;
  map?: THREE.Texture;
  isSrgb?: boolean;
  alphaTest?: number;
  doubleSide?: boolean;
  useCrownAo?: boolean;
}

export interface BakeImpostorOptions {
  gridSize?: number; // default 6 (36 views)
  atlasRes?: number; // 1024 mobile / 1536 desktop
  paddingPx?: number; // explicit gutter between cells to stop mipmap bleed
  clearHex?: number; // foliage-matched background RGB to prevent dark cutout halos
}

/**
 * Renders a stylized tree prototype once during scene load into two crisp
 * hemi-octahedral atlases:
 *   1. Albedo + Alpha (cutout silhouette + base colors with subtle root AO)
 *   2. World-Space Normal RGB (dynamic sunlight + Fresnel rim in fragment shader)
 */
export function bakeHemiOctahedralImpostor(
  renderer: THREE.WebGLRenderer,
  parts: BakeImpostorPart[],
  opts: BakeImpostorOptions = {},
): ImpostorAtlasResult {
  const gridSize = opts.gridSize ?? 6;
  const atlasRes = opts.atlasRes ?? 1024;
  const paddingPx = opts.paddingPx ?? Math.max(4, Math.round(atlasRes / 192));

  // Build isolated temporary scene + bounding sphere centered above ground
  const bakeScene = new THREE.Scene();
  const albedoMeshes: THREE.Mesh[] = [];
  const albedoMats: THREE.ShaderMaterial[] = [];
  const normalMats: THREE.ShaderMaterial[] = [];

  const bbox = new THREE.Box3();
  const tmpBox = new THREE.Box3();
  for (const part of parts) {
    part.geometry.computeBoundingBox();
    if (part.geometry.boundingBox) {
      tmpBox.copy(part.geometry.boundingBox);
      bbox.union(tmpBox);
    }
    // Ensure aCrownData attribute exists so ShaderMaterial compiles cleanly even on trunk parts
    if (!part.geometry.getAttribute('aCrownData')) {
      const count = part.geometry.getAttribute('position').count;
      const ones = new Float32Array(count * 3);
      for (let k = 0; k < count * 3; k++) ones[k] = 1.0;
      part.geometry.setAttribute('aCrownData', new THREE.BufferAttribute(ones, 3));
    }
    const mat = createBakeAlbedoMaterial(part);
    const nMat = createBakeNormalMaterial(part);
    const mesh = new THREE.Mesh(part.geometry, mat);
    bakeScene.add(mesh);
    albedoMeshes.push(mesh);
    albedoMats.push(mat);
    normalMats.push(nMat);
  }

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bbox.getSize(size);
  bbox.getCenter(center);
  // Keep vertical pivot balanced around canopy+trunk bounds so billboard matches LOD0
  const captureRadius = Math.max(size.x, size.y, size.z) * 0.56;
  const centerY = center.y;

  const makeTarget = () =>
    new THREE.WebGLRenderTarget(atlasRes, atlasRes, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });

  const albedoTarget = makeTarget();
  const normalTarget = makeTarget();

  // Save renderer state to restore cleanly after baking
  const prevTarget = renderer.getRenderTarget();
  const prevToneMapping = renderer.toneMapping;
  const prevColorSpace = renderer.outputColorSpace;
  const prevClearColor = new THREE.Color();
  renderer.getClearColor(prevClearColor);
  const prevClearAlpha = renderer.getClearAlpha();
  const prevAutoClear = renderer.autoClear;
  const prevScissorTest = renderer.getScissorTest();
  const prevShadowEnabled = renderer.shadowMap.enabled;

  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.shadowMap.enabled = false;
  renderer.autoClear = false;
  renderer.setClearColor(0x000000, 0.0);

  const ortho = new THREE.OrthographicCamera(
    -captureRadius,
    captureRadius,
    captureRadius,
    -captureRadius,
    0.5,
    captureRadius * 6.0,
  );
  const targetVec = new THREE.Vector3(0, centerY, 0);
  const cellFull = Math.floor(atlasRes / gridSize);
  const innerSize = Math.max(8, cellFull - paddingPx * 2);

  const renderGridToTarget = (
    rt: THREE.WebGLRenderTarget,
    useNormalMat: boolean,
    clearHex: number,
  ) => {
    for (let i = 0; i < albedoMeshes.length; i++) {
      albedoMeshes[i].material = useNormalMat ? normalMats[i] : albedoMats[i];
    }

    renderer.setRenderTarget(rt);
    renderer.setScissorTest(false);
    renderer.setClearColor(clearHex, 0.0);
    renderer.setViewport(0, 0, atlasRes, atlasRes);
    renderer.clearColor();
    renderer.clearDepth();

    const maxIdx = gridSize - 1;
    for (let iy = 0; iy < gridSize; iy++) {
      for (let ix = 0; ix < gridSize; ix++) {
        const u = ix / maxIdx;
        const v = iy / maxIdx;
        const [dx, dy, dz] = hemiOctGridToDir(u, v);

        // Keep top-down zenith camera stably oriented without gimbal flip
        if (dy > 0.985) {
          ortho.up.set(0, 0, -1);
        } else {
          ortho.up.set(0, 1, 0);
        }
        const camDist = captureRadius * 3.0;
        ortho.position.set(dx * camDist, centerY + dy * camDist, dz * camDist);
        ortho.lookAt(targetVec);
        ortho.updateMatrixWorld();

        const vx = ix * cellFull + paddingPx;
        const vy = iy * cellFull + paddingPx;
        renderer.setViewport(vx, vy, innerSize, innerSize);
        renderer.setScissor(vx, vy, innerSize, innerSize);
        renderer.setScissorTest(true);
        renderer.clear(true, true, false);
        renderer.render(bakeScene, ortho);
      }
    }
  };

  // Clear alpha=0 pixels with foliage-matched RGB (no dark bilinear cutout halos!)
  renderGridToTarget(albedoTarget, false, opts.clearHex ?? 0x3b6e44);
  renderGridToTarget(normalTarget, true, 0x80c080);

  // Restore exact renderer state
  renderer.setScissorTest(prevScissorTest);
  renderer.autoClear = prevAutoClear;
  renderer.setClearColor(prevClearColor, prevClearAlpha);
  renderer.toneMapping = prevToneMapping;
  renderer.outputColorSpace = prevColorSpace;
  renderer.shadowMap.enabled = prevShadowEnabled;
  renderer.setRenderTarget(prevTarget);

  for (const m of albedoMats) m.dispose();
  for (const nm of normalMats) nm.dispose();

  return {
    albedoTarget,
    normalTarget,
    gridSize,
    atlasRes,
    paddingPx,
    captureRadius,
    centerY,
    dispose: () => {
      albedoTarget.dispose();
      normalTarget.dispose();
    },
  };
}

export interface HemiOctMaterialOptions {
  atlas: ImpostorAtlasResult;
  sunDir: THREE.Vector3;
  sharedAnimeGlsl: string;
  fadeStart: number; // e.g. 155 u (LOD1 -> LOD2 transition center)
  fadeBand?: number; // e.g. 12 u Bayer dither crossfade
  maxDist: number;   // e.g. 1350 u
  shadowTintHex: number;
  outerShadowHex: number;
  alphaTest?: number;
  mipBoost?: number;
  isConifer?: boolean;
}

/**
 * Instanced Hemi-Octahedral Impostor ShaderMaterial:
 * - Rotates quad toward camera (full 3D spherical billboard pivoted at ground center!)
 * - Computes 3-cell barycentric blending across hemi-octahedral views
 * - Dynamic cel-shading using reconstructed world-space normals
 * - Alpha cutout (configurable alphaTest, FrontSide) + Bayer 4x4 ordered dither crossfade
 */
export function createHemiOctImpostorMaterial(opts: HemiOctMaterialOptions): THREE.ShaderMaterial {
  const { atlas, sunDir, sharedAnimeGlsl, fadeStart, fadeBand = 12, maxDist } = opts;
  const alphaTestVal = opts.alphaTest ?? 0.45;
  const mipBoostVal = opts.mipBoost ?? 0.12;
  const cellFull = Math.floor(atlas.atlasRes / atlas.gridSize);
  const uvCellSpan = cellFull / atlas.atlasRes;
  const uvPad = atlas.paddingPx / atlas.atlasRes;
  const uvInner = (cellFull - atlas.paddingPx * 2) / atlas.atlasRes;

  return new THREE.ShaderMaterial({
    uniforms: {
      uAlbedoAtlas: { value: atlas.albedoTarget.texture },
      uNormalAtlas: { value: atlas.normalTarget.texture },
      uSunDir: { value: sunDir.clone().normalize() },
      uGridSize: { value: atlas.gridSize },
      uUvCellSpan: { value: uvCellSpan },
      uUvPad: { value: uvPad },
      uUvInner: { value: uvInner },
      uCaptureRadius: { value: atlas.captureRadius },
      uCenterY: { value: atlas.centerY },
      uFadeStart: { value: fadeStart },
      uFadeBand: { value: fadeBand },
      uMaxDist: { value: maxDist },
      uShadowTint: { value: new THREE.Color(opts.shadowTintHex) },
      uOuterShadow: { value: new THREE.Color(opts.outerShadowHex) },
      uAlphaTest: { value: alphaTestVal },
      uMipBoost: { value: mipBoostVal },
      uIsConifer: { value: opts.isConifer ? 1.0 : 0.0 },
    },
    side: THREE.FrontSide,
    alphaTest: alphaTestVal,
    vertexShader: /* glsl */ `
      uniform float uGridSize;
      uniform float uCaptureRadius;
      uniform float uCenterY;

      varying vec2 vQuadUv;
      varying vec3 vWorldPos;
      varying vec3 vTreeCenterW;
      varying float vCamDist;
      varying float vYawSin;
      varying float vYawCos;
      varying vec3 vInstColor;
      flat varying vec2 vCell0;
      flat varying vec2 vCell1;
      flat varying vec2 vCell2;
      flat varying vec3 vBary;

      vec2 dirToHemiOct(vec3 d) {
        d.y = max(0.0, d.y);
        float l1 = max(abs(d.x) + d.y + abs(d.z), 1e-5);
        vec2 s = d.xz / l1;
        return vec2(s.x + s.y, s.x - s.y) * 0.5 + 0.5;
      }

      vec3 hemiOctToDir(vec2 uv) {
        vec2 o = uv * 2.0 - 1.0;
        vec2 nxz = vec2((o.x + o.y) * 0.5, (o.x - o.y) * 0.5);
        float ny = 1.0 - abs(nxz.x) - abs(nxz.y);
        return normalize(vec3(nxz.x, max(0.0, ny), nxz.y));
      }

      void main() {
        #ifdef USE_INSTANCING_COLOR
          vInstColor = instanceColor;
        #else
          vInstColor = vec3(1.0);
        #endif
        // Instance origin anchored cleanly at ground getExactRenderSurfaceHeight(x, z)
        vec3 baseW = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float instScale = length(instanceMatrix[0].xyz);
        vec3 instRight = normalize(instanceMatrix[0].xyz);
        vYawCos = instRight.x;
        vYawSin = -instRight.z;

        vec3 centerW = baseW + vec3(0.0, uCenterY * instScale, 0.0);
        vTreeCenterW = centerW;

        vec3 toCamW = cameraPosition - centerW;
        float camDist = length(toCamW);
        vCamDist = camDist;
        vec3 viewDirW = toCamW / max(camDist, 1e-4);

        // Rotate view direction into tree's local yaw frame (transpose of Y-rotation)
        vec3 localView = normalize(vec3(
          viewDirW.x * vYawCos - viewDirW.z * vYawSin,
          max(0.02, viewDirW.y),
          viewDirW.x * vYawSin + viewDirW.z * vYawCos
        ));

        vec2 octUv = clamp(dirToHemiOct(localView), 0.0, 1.0);
        float maxIdx = uGridSize - 1.0;
        vec2 fGrid = octUv * maxIdx;
        vec2 iCell = min(floor(fGrid), vec2(maxIdx - 1.0));
        vec2 f = fGrid - iCell;

        if (f.x + f.y <= 1.0) {
          vCell0 = iCell;
          vCell1 = iCell + vec2(1.0, 0.0);
          vCell2 = iCell + vec2(0.0, 1.0);
          vBary = vec3(1.0 - f.x - f.y, f.x, f.y);
        } else {
          vCell0 = iCell + vec2(1.0, 1.0);
          vCell1 = iCell + vec2(0.0, 1.0);
          vCell2 = iCell + vec2(1.0, 0.0);
          vBary = vec3(f.x + f.y - 1.0, 1.0 - f.x, 1.0 - f.y);
        }

        // Camera-facing spherical billboard pivoted around centerW (never flattens when flying overhead!)
        vec3 upRef = viewDirW.y > 0.96 ? vec3(0.0, 0.0, -1.0) : vec3(0.0, 1.0, 0.0);
        vec3 rightW = normalize(cross(upRef, viewDirW));
        vec3 upW = cross(viewDirW, rightW);

        // PlaneGeometry(2, 2) local x,y in [-1, 1] scaled cleanly by captureRadius * instScale
        float halfSize = uCaptureRadius * instScale;
        vec3 worldPos = centerW + (rightW * position.x + upW * position.y) * halfSize;
        vWorldPos = worldPos;
        vQuadUv = uv;

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAlbedoAtlas;
      uniform sampler2D uNormalAtlas;
      uniform vec3 uSunDir;
      uniform float uUvCellSpan;
      uniform float uUvPad;
      uniform float uUvInner;
      uniform float uFadeStart;
      uniform float uFadeBand;
      uniform float uMaxDist;
      uniform vec3 uShadowTint;
      uniform vec3 uOuterShadow;
      uniform float uAlphaTest;
      uniform float uMipBoost;
      uniform float uIsConifer;

      varying vec2 vQuadUv;
      varying vec3 vWorldPos;
      varying vec3 vTreeCenterW;
      varying float vCamDist;
      varying float vYawSin;
      varying float vYawCos;
      varying vec3 vInstColor;
      flat varying vec2 vCell0;
      flat varying vec2 vCell1;
      flat varying vec2 vCell2;
      flat varying vec3 vBary;

      ${sharedAnimeGlsl}

      float bayer4x4(vec2 fragCoord) {
        int x = int(mod(fragCoord.x, 4.0));
        int y = int(mod(fragCoord.y, 4.0));
        int idx = y * 4 + x;
        if (idx == 0) return 0.0/16.0;  if (idx == 1) return 8.0/16.0;
        if (idx == 2) return 2.0/16.0;  if (idx == 3) return 10.0/16.0;
        if (idx == 4) return 12.0/16.0; if (idx == 5) return 4.0/16.0;
        if (idx == 6) return 14.0/16.0; if (idx == 7) return 6.0/16.0;
        if (idx == 8) return 3.0/16.0;  if (idx == 9) return 11.0/16.0;
        if (idx == 10) return 1.0/16.0; if (idx == 11) return 9.0/16.0;
        if (idx == 12) return 15.0/16.0;if (idx == 13) return 7.0/16.0;
        if (idx == 14) return 13.0/16.0;return 5.0/16.0;
      }

      vec2 cellToAtlasUv(vec2 cell, vec2 localUv) {
        return cell * uUvCellSpan + uUvPad + clamp(localUv, 0.0, 1.0) * uUvInner;
      }

      void main() {
        // Complementary ordered Bayer 4x4 crossfade on LOD1 -> LOD2 entry & max visibility fade
        float ditherIn = smoothstep(uFadeStart - uFadeBand * 0.5, uFadeStart + uFadeBand * 0.5, vCamDist);
        float ditherOut = 1.0 - smoothstep(uMaxDist - 140.0, uMaxDist, vCamDist);
        if (ditherIn < 0.01 || ditherOut < 0.01) discard;
        float bayer = bayer4x4(gl_FragCoord.xy);
        if (ditherIn < 0.99 && bayer >= ditherIn) discard;
        if (ditherOut < 0.99 && bayer < 1.0 - ditherOut) discard;

        // 3-cell barycentric blend from hemi-octahedral albedo & normal atlases
        vec2 uv0 = cellToAtlasUv(vCell0, vQuadUv);
        vec2 uv1 = cellToAtlasUv(vCell1, vQuadUv);
        vec2 uv2 = cellToAtlasUv(vCell2, vQuadUv);

        vec4 a0 = texture2D(uAlbedoAtlas, uv0);
        vec4 a1 = texture2D(uAlbedoAtlas, uv1);
        vec4 a2 = texture2D(uAlbedoAtlas, uv2);

        float alpha = a0.a * vBary.x + a1.a * vBary.y + a2.a * vBary.z;
        float covBoost = mix(1.0, 1.0 + uMipBoost, smoothstep(140.0, 520.0, vCamDist));
        if (clamp(alpha * covBoost, 0.0, 1.0) < uAlphaTest) discard;

        float w0 = a0.a * vBary.x;
        float w1 = a1.a * vBary.y;
        float w2 = a2.a * vBary.z;
        float wSum = max(w0 + w1 + w2, 1e-4);

        vec3 albedo = (a0.rgb * w0 + a1.rgb * w1 + a2.rgb * w2) / wSum;
        vec3 n0 = texture2D(uNormalAtlas, uv0).rgb * 2.0 - 1.0;
        vec3 n1 = texture2D(uNormalAtlas, uv1).rgb * 2.0 - 1.0;
        vec3 n2 = texture2D(uNormalAtlas, uv2).rgb * 2.0 - 1.0;
        vec3 nLocal = normalize(n0 * w0 + n1 * w1 + n2 * w2);

        float warmMask = 0.0;
        float greenMask = 0.0;
        #ifdef USE_INSTANCING_COLOR
          // Tint foliage pixels while preserving neutral white birch & warm brown bark (zero green/yellow trunk bleed)
          greenMask = smoothstep(0.02, 0.09, albedo.g - max(albedo.r, albedo.b) * 0.98);
          warmMask = smoothstep(0.04, 0.24, vInstColor.r - vInstColor.g * 0.72) * greenMask;
          float aLum = max(dot(albedo, vec3(0.299, 0.587, 0.114)), 0.001);
          float iLum = max(dot(vInstColor, vec3(0.299, 0.587, 0.114)), 0.001);
          float depthBias = mix(0.84, 1.04, clamp(iLum / 0.48, 0.0, 1.0));
          vec3 tinted = vInstColor * (aLum / iLum) * depthBias;
          albedo = mix(albedo, tinted, greenMask * 0.94);
        #endif

        // Rotate reconstructed local normal back into world space using instance yaw
        vec3 nWorld = normalize(vec3(
          nLocal.x * vYawCos + nLocal.z * vYawSin,
          nLocal.y,
          -nLocal.x * vYawSin + nLocal.z * vYawCos
        ));

        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float ndl = dot(nWorld, sun) * 0.5 + 0.5;

        // Soft Genshin dual-band cel shading synced with LOD0/LOD1 & all 6 day/night phases (no pastel wash!)
        float dayPop = smoothstep(-0.04, 0.28, uCycleSunY);
        float band1 = smoothstep(0.30, 0.48, ndl);
        float band2 = smoothstep(0.58, 0.78, ndl);
        vec3 coolShade = mix(uOuterShadow * 1.04, uCycleShadowTint * 1.24, 0.58);
        vec3 warmShade = mix(uCycleShadowTint * 0.88, vec3(0.66, 0.38, 0.24), dayPop * 0.76);
        vec3 shadowTint = mix(coolShade, warmShade, warmMask);
        vec3 litTint = mix(uCycleKeyCol * 0.98, vec3(1.03, 1.02, 0.86), dayPop * 0.32);
        vec3 moonTint = mix(vec3(0.62, 0.82, 1.12), vec3(0.42, 0.56, 0.72), uIsConifer);
        litTint = mix(litTint, moonTint, uCycleMoonFactor * mix(0.65, 0.52, uIsConifer));
        vec3 shadowFloor = albedo * mix(0.28, 0.42, dayPop);
        shadowFloor = mix(shadowFloor, albedo * mix(0.22, 0.34, dayPop), uIsConifer);
        vec3 shadowCol = max(mix(albedo * shadowTint, albedo * 0.48, 0.42), shadowFloor);
        vec3 midCol = albedo * mix(vec3(0.92, 0.96, 0.92), litTint, 0.34);
        vec3 litCol = albedo * litTint * mix(1.04, 0.96, uIsConifer);
        vec3 col = mix(shadowCol, midCol, band1);
        col = mix(col, litCol, band2 * 0.70);
        col *= mix(0.60, 1.00, clamp(uCycleLightScale, 0.0, 1.0));

        float rim = pow(1.0 - max(dot(nWorld, -viewDir), 0.0), 2.8);
        float backSun = pow(max(dot(viewDir, sun), 0.0), 3.6);
        vec3 sssBase = mix(vec3(0.46, 0.74, 0.20), vec3(0.88, 0.56, 0.24), warmMask);
        vec3 sssCol = mix(sssBase, uCycleKeyCol * 0.60, uCycleMoonFactor);
        float coniferSssScale = mix(1.0, mix(0.18, 0.55, dayPop), uIsConifer);
        float coniferRimScale = mix(1.0, mix(0.20, 0.52, dayPop), uIsConifer);
        col += sssCol * backSun * 0.14 * mix(0.32, 1.0, dayPop) * greenMask * coniferSssScale;
        col += mix(uCycleKeyCol, vec3(0.98, 0.92, 0.76), 0.28) * rim * mix(0.07, 0.12, uCycleMoonFactor) * coniferRimScale;
        col = col / (1.0 + max(col - 0.82, vec3(0.0)) * 0.55);

        col = applyAerialPerspective(col, vTreeCenterW, viewDir, sun);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
