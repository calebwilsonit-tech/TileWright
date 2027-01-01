import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import type { TileMap } from '../tilemap/tilemap';
import { sampleWorldGroundY } from './physics3d';
import type { NavMesh3D } from './nav3d';
import { SceneDepthPass3D, VolumetricFogPass3D, applyMaterialRealism3D, makeBeamUniforms3D, type BeamUniforms3D } from './realism3d';
import {
  defaultPostProcess3D,
  defaultTerrain3D,
  defaultWater3D,
  resolveAmbientOcclusion3D,
  resolveVolumetricFog3D,
  type Camera3D,
  type Collider3D,
  type Environment3D,
  type Light3D,
  type Material3D,
  type PostProcess3D,
  type Scatter3D,
  type Terrain3D,
  type Water3D,
} from './types';

export type AssetBytesLoader = (assetPath: string) => Promise<Uint8Array | null>;

const _textureCache = new Map<string, THREE.Texture>();
let _toonGradient: THREE.DataTexture | null = null;

function getToonGradient(): THREE.DataTexture {
  if (_toonGradient) return _toonGradient;
  const data = new Uint8Array([70, 145, 210, 255]);
  const tex = new THREE.DataTexture(data, 4, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  _toonGradient = tex;
  return tex;
}

function applyUvSettings(tex: THREE.Texture, m: Material3D): void {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(m.uvRepeatX ?? 1, m.uvRepeatY ?? 1);
  tex.offset.set(m.uvOffsetX ?? 0, m.uvOffsetY ?? 0);
  tex.needsUpdate = true;
}

function loadTextureAsync(
  assetPath: string,
  loader: AssetBytesLoader | undefined,
  srgb: boolean,
  m: Material3D,
  onReady: (tex: THREE.Texture) => void,
): void {
  const key = `${assetPath}|${srgb ? 'srgb' : 'lin'}|${m.uvRepeatX ?? 1}x${m.uvRepeatY ?? 1}|${m.uvOffsetX ?? 0},${m.uvOffsetY ?? 0}`;
  const cached = _textureCache.get(key);
  if (cached) {
    onReady(cached);
    return;
  }

  const finishFromUrl = (url: string, revoke: boolean): void => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const tex = new THREE.Texture(img);
      if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
      applyUvSettings(tex, m);
      _textureCache.set(key, tex);
      onReady(tex);
      if (revoke) URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      if (revoke) URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  if (assetPath.startsWith('data:') || assetPath.startsWith('blob:') || assetPath.startsWith('http')) {
    finishFromUrl(assetPath, false);
  } else if (loader) {
    void loader(assetPath).then((bytes) => {
      if (!bytes) return;
      const ext = assetPath.toLowerCase().endsWith('.jpg') || assetPath.toLowerCase().endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: ext }));
      finishFromUrl(url, true);
    });
  }
}

/**
 * Create a Three.js Material supporting full PBR texture maps (albedo, normal, roughness, metalness, AO, emissive),
 * UV tiling/offset, and built-in Shader Presets (standard, toon, hologram, water, fresnelGlow, custom GLSL)!
 */
export function createAdvancedMaterial3D(
  m: Material3D,
  loadAssetBytes?: AssetBytesLoader,
): THREE.Material {
  const preset = m.shaderPreset ?? 'standard';

  if (preset === 'toon') {
    const mat = new THREE.MeshToonMaterial({
      color: m.color,
      emissive: m.emissive,
      emissiveIntensity: m.emissiveIntensity,
      opacity: m.opacity,
      transparent: m.transparent || m.opacity < 0.999,
      wireframe: m.wireframe,
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      gradientMap: getToonGradient(),
    });
    if (m.textureAsset) {
      loadTextureAsync(m.textureAsset, loadAssetBytes, true, m, (tex) => {
        mat.map = tex;
        mat.needsUpdate = true;
      });
    }
    return mat;
  }

  if (preset === 'hologram' || preset === 'water' || preset === 'fresnelGlow' || preset === 'custom') {
    const defaultVert = `
      uniform float uTime;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 transformed = position;
        ${preset === 'water' ? 'transformed.y += sin(transformed.x * 2.5 + uTime * 2.0) * 0.04 + cos(transformed.z * 2.1 + uTime * 1.7) * 0.04;' : ''}
        #include <project_vertex>
        vec4 wp = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
      }
    `;

    let frag = m.customFragmentShader?.trim() || '';
    if (preset === 'hologram') {
      frag = `
        uniform float uTime;
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec3 vNormalW;
        varying vec3 vWorldPos;
        void main() {
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float fresnel = pow(1.0 - abs(dot(normalize(vNormalW), viewDir)), 2.2);
          float scan = 0.65 + 0.35 * sin(vWorldPos.y * 28.0 - uTime * 6.0);
          vec3 col = uColor * (0.45 + fresnel * 1.6) * scan;
          gl_FragColor = vec4(col, clamp((0.28 + fresnel * 0.72) * uOpacity, 0.05, 1.0));
        }
      `;
    } else if (preset === 'water') {
      frag = `
        uniform float uTime;
        uniform vec3 uColor;
        uniform vec3 uEmissive;
        uniform float uOpacity;
        varying vec3 vNormalW;
        varying vec3 vWorldPos;
        varying vec2 vUv;
        void main() {
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float ripple = sin(vWorldPos.x * 4.5 + uTime * 2.2) * cos(vWorldPos.z * 4.0 - uTime * 1.8) * 0.12;
          vec3 n = normalize(vNormalW + vec3(ripple, 0.0, ripple));
          float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
          vec3 deep = uColor * 0.55;
          vec3 skyTint = mix(uColor, vec3(0.75, 0.92, 1.0), 0.5) + uEmissive * 0.3;
          vec3 col = mix(deep, skyTint, clamp(fresnel * 1.2 + 0.2, 0.0, 1.0));
          float spec = pow(max(dot(reflect(-normalize(vec3(0.4, 0.85, 0.3)), n), viewDir), 0.0), 32.0);
          col += vec3(0.85, 0.95, 1.0) * spec * 0.55;
          gl_FragColor = vec4(col, clamp(uOpacity, 0.15, 0.96));
        }
      `;
    } else if (preset === 'fresnelGlow') {
      frag = `
        uniform float uTime;
        uniform vec3 uColor;
        uniform vec3 uEmissive;
        uniform float uOpacity;
        varying vec3 vNormalW;
        varying vec3 vWorldPos;
        void main() {
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float rim = pow(1.0 - abs(dot(normalize(vNormalW), viewDir)), 2.6);
          float pulse = 0.85 + 0.15 * sin(uTime * 3.5);
          vec3 glow = length(uEmissive) > 0.01 ? uEmissive : uColor * 1.4;
          vec3 col = uColor * 0.45 + glow * rim * 1.5 * pulse;
          gl_FragColor = vec4(col, uOpacity);
        }
      `;
    } else if (!frag) {
      frag = `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec3 vNormalW;
        void main() {
          float ndl = max(dot(normalize(vNormalW), normalize(vec3(0.5, 0.8, 0.4))), 0.2);
          gl_FragColor = vec4(uColor * ndl, uOpacity);
        }
      `;
    }

    const sm = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(m.color) },
        uEmissive: { value: new THREE.Color(m.emissive) },
        uOpacity: { value: m.opacity },
      },
      vertexShader: (preset === 'custom' && m.customVertexShader?.trim()) || defaultVert,
      fragmentShader: frag,
      transparent: preset === 'hologram' || preset === 'water' || m.transparent || m.opacity < 0.999,
      wireframe: m.wireframe,
      side: m.doubleSided || preset === 'hologram' ? THREE.DoubleSide : THREE.FrontSide,
      depthWrite: preset !== 'hologram',
    });
    sm.userData.animatedShader = true;
    return sm;
  }

  // Standard full PBR material with texture maps
  const mat = new THREE.MeshStandardMaterial({
    color: m.color,
    emissive: m.emissive,
    emissiveIntensity: m.emissiveIntensity,
    roughness: m.roughness,
    metalness: m.metalness,
    opacity: m.opacity,
    transparent: m.transparent || m.opacity < 0.999,
    wireframe: m.wireframe,
    flatShading: m.flatShading,
    side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    envMapIntensity: m.envMapIntensity ?? 1.0,
  });

  if (m.textureAsset) {
    loadTextureAsync(m.textureAsset, loadAssetBytes, true, m, (tex) => {
      mat.map = tex;
      mat.needsUpdate = true;
    });
  }
  if (m.normalMapAsset) {
    const ns = m.normalScale ?? 1;
    mat.normalScale.set(ns, ns);
    loadTextureAsync(m.normalMapAsset, loadAssetBytes, false, m, (tex) => {
      mat.normalMap = tex;
      mat.needsUpdate = true;
    });
  }
  if (m.roughnessMapAsset) {
    loadTextureAsync(m.roughnessMapAsset, loadAssetBytes, false, m, (tex) => {
      mat.roughnessMap = tex;
      mat.needsUpdate = true;
    });
  }
  if (m.metalnessMapAsset) {
    loadTextureAsync(m.metalnessMapAsset, loadAssetBytes, false, m, (tex) => {
      mat.metalnessMap = tex;
      mat.needsUpdate = true;
    });
  }
  if (m.aoMapAsset) {
    loadTextureAsync(m.aoMapAsset, loadAssetBytes, false, m, (tex) => {
      mat.aoMap = tex;
      mat.needsUpdate = true;
    });
  }
  if (m.emissiveMapAsset) {
    loadTextureAsync(m.emissiveMapAsset, loadAssetBytes, true, m, (tex) => {
      mat.emissiveMap = tex;
      mat.needsUpdate = true;
    });
  }
  applyMaterialRealism3D(mat, m);
  return mat;
}

/** Cache key covering every Environment3D field that affects the generated PMREM reflection map. */
export function environmentIblCacheKey(env: Environment3D): string {
  const preset = env.iblPreset ?? 'sky';
  if (preset === 'none' || preset === 'studio') return preset;
  if (preset === 'hdri') return `hdri|${env.hdriAsset ?? ''}`;
  const sunY = Math.max(4, env.sunY);
  const len = Math.hypot(env.sunX, sunY, env.sunZ) || 1;
  const sx = Math.round((env.sunX / len) * 1000);
  const sy = Math.round((sunY / len) * 1000);
  const sz = Math.round((env.sunZ / len) * 1000);
  return `${preset}|${env.skyColor}|${env.horizonColor}|${env.groundColor}|${env.sunColor}|${sx},${sy},${sz}`;
}

/** Generate a PMREM environment map for crisp PBR reflections (studio / sky / sunset / night / HDRI). */
export function buildEnvironmentIBL(
  renderer: THREE.WebGLRenderer,
  env: Environment3D,
  loadAssetBytes?: AssetBytesLoader,
  onReady?: (rt: THREE.WebGLRenderTarget | null) => void,
): THREE.WebGLRenderTarget | null {
  const preset = env.iblPreset ?? 'sky';
  if (preset === 'none') {
    onReady?.(null);
    return null;
  }

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  if (preset === 'hdri' && env.hdriAsset && loadAssetBytes) {
    void loadAssetBytes(env.hdriAsset).then((bytes) => {
      if (!bytes) {
        pmrem.dispose();
        onReady?.(null);
        return;
      }
      try {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const rgbe = new RGBELoader();
        const parsed = rgbe.parse(copy.buffer);
        const tex = new THREE.DataTexture(parsed.data, parsed.width, parsed.height);
        if (parsed.type !== undefined) tex.type = parsed.type;
        tex.mapping = THREE.EquirectangularReflectionMapping;
        tex.needsUpdate = true;
        const rt = pmrem.fromEquirectangular(tex);
        tex.dispose();
        pmrem.dispose();
        onReady?.(rt);
      } catch {
        pmrem.dispose();
        onReady?.(null);
      }
    }, () => {
      pmrem.dispose();
      onReady?.(null);
    });
    return null;
  }

  if (preset === 'studio') {
    const room = new RoomEnvironment();
    const rt = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    onReady?.(rt);
    return rt;
  }

  // Procedural sky/sunset/night reflection dome
  const mini = new THREE.Scene();
  const topHex = preset === 'sunset' ? 0x3b1d5e : preset === 'night' ? 0x060b19 : env.skyColor;
  const horHex = preset === 'sunset' ? 0xf97316 : preset === 'night' ? 0x162447 : env.horizonColor;
  const botHex = preset === 'sunset' ? 0x2b1b2d : preset === 'night' ? 0x090d16 : env.groundColor;

  const domeGeo = new THREE.SphereGeometry(20, 16, 12);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      topColor: { value: new THREE.Color(topHex) },
      horizonColor: { value: new THREE.Color(horHex) },
      bottomColor: { value: new THREE.Color(botHex) },
    },
    vertexShader: `varying vec3 vPos; void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform vec3 topColor; uniform vec3 horizonColor; uniform vec3 bottomColor;
      varying vec3 vPos;
      void main() {
        float h = normalize(vPos).y;
        vec3 c = h >= 0.0 ? mix(horizonColor, topColor, pow(h, 0.6)) : mix(horizonColor, bottomColor, pow(-h, 0.5));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
  mini.add(new THREE.Mesh(domeGeo, domeMat));

  // Add bright specular sun disk for realistic metallic highlights
  const sunBall = new THREE.Mesh(
    new THREE.SphereGeometry(2.2, 12, 8),
    new THREE.MeshBasicMaterial({ color: preset === 'night' ? 0x93c5fd : (env.sunColor ?? 0xfff8e7) }),
  );
  sunBall.position.set(env.sunX, Math.max(4, env.sunY), env.sunZ).normalize().multiplyScalar(15);
  mini.add(sunBall);

  const rt = pmrem.fromScene(mini, 0.04);
  domeGeo.dispose();
  domeMat.dispose();
  (sunBall.geometry as THREE.BufferGeometry).dispose();
  (sunBall.material as THREE.Material).dispose();
  pmrem.dispose();
  onReady?.(rt);
  return rt;
}

const ColorGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uVignette: { value: 0.2 },
    uSaturation: { value: 1.06 },
    uContrast: { value: 1.04 },
    uChromatic: { value: 0.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform float uSaturation;
    uniform float uContrast;
    uniform float uChromatic;
    varying vec2 vUv;
    void main() {
      vec2 dir = vUv - 0.5;
      vec3 col;
      if (uChromatic > 0.0001) {
        col.r = texture2D(tDiffuse, vUv + dir * uChromatic).r;
        col.g = texture2D(tDiffuse, vUv).g;
        col.b = texture2D(tDiffuse, vUv - dir * uChromatic).b;
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }
      // Saturation
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      // Contrast
      col = (col - 0.5) * uContrast + 0.5;
      // Vignette
      float dist = length(dir) * 1.414;
      float vig = 1.0 - smoothstep(0.55, 1.35, dist) * uVignette;
      col *= vig;
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};

/** Whether the scene needs the composer at all (any post effect, ambient occlusion or volumetric fog). */
export function needsPostPipeline3D(env: Environment3D): boolean {
  return Boolean(env.postProcess?.enabled || env.ambientOcclusion?.enabled || env.volumetricFog?.enabled);
}

/** The passes that read scene depth. Built the first time a scene asks for one, so other scenes pay nothing. */
interface DepthPasses {
  scene: SceneDepthPass3D;
  ao: GTAOPass;
  fog: VolumetricFogPass3D;
}

/** Three.js EffectComposer post-processing pipeline (AO + Volumetric Fog + Bloom + Color Grading / Vignette / Chromatic Aberration). */
export class PostProcessPipeline3D {
  readonly composer: EffectComposer;
  readonly renderPass: RenderPass;
  readonly bloomPass: UnrealBloomPass;
  readonly gradePass: ShaderPass;
  readonly outputPass: OutputPass;
  enabled = false;
  private depth: DepthPasses | null = null;

  constructor(
    renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    camera: THREE.Camera,
    private width: number,
    private height: number,
    private readonly beams: BeamUniforms3D = makeBeamUniforms3D(),
  ) {
    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(scene, camera);
    const dpr = renderer.getPixelRatio();
    const hw = Math.max(1, Math.floor(width * dpr * 0.5));
    const hh = Math.max(1, Math.floor(height * dpr * 0.5));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(hw, hh), 0.45, 0.35, 0.82);
    this.gradePass = new ShaderPass(ColorGradeShader);
    this.outputPass = new OutputPass();

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.gradePass);
    this.composer.addPass(this.outputPass);
    this.bloomPass.setSize(hw, hh);
  }

  configure(cfg?: Partial<PostProcess3D>, env?: Environment3D): void {
    const p = defaultPostProcess3D(cfg);
    const ao = resolveAmbientOcclusion3D(env?.ambientOcclusion);
    const fog = resolveVolumetricFog3D(env?.volumetricFog);
    this.enabled = p.enabled || ao.enabled || fog.enabled;
    if ((ao.enabled || fog.enabled) && !this.depth) this.depth = this.buildDepthPasses();
    if (this.depth) {
      const useDepth = ao.enabled || fog.enabled;
      this.renderPass.enabled = !useDepth;
      this.depth.scene.enabled = useDepth;
      this.depth.ao.enabled = ao.enabled && ao.intensity > 0;
      this.depth.ao.blendIntensity = ao.intensity;
      this.depth.ao.updateGtaoMaterial({ radius: ao.radius, distanceExponent: 1, thickness: 1, scale: 1.8, samples: 8 });
      this.depth.ao.updatePdMaterial({ samples: 8, rings: 2 });
      this.depth.fog.enabled = fog.enabled && fog.density > 0;
      this.depth.fog.configure(fog, env?.fogColor ?? 0xffffff);
      this.depth.fog.setWater(env?.water?.enabled ? env.water.levelY : null);
    }
    this.gradePass.enabled = p.enabled;
    this.bloomPass.enabled = p.enabled && p.bloomEnabled && p.bloomStrength > 0.001;
    this.bloomPass.strength = p.bloomStrength;
    this.bloomPass.radius = p.bloomRadius;
    this.bloomPass.threshold = p.bloomThreshold;
    this.gradePass.uniforms.uVignette!.value = p.vignette;
    this.gradePass.uniforms.uSaturation!.value = p.saturation;
    this.gradePass.uniforms.uContrast!.value = p.contrast;
    this.gradePass.uniforms.uChromatic!.value = p.chromaticAberration;
  }

  private applyHalfResSizes(): void {
    const dpr = this.composer.renderer.getPixelRatio();
    const hw = Math.max(1, Math.floor(Math.max(1, this.width) * dpr * 0.5));
    const hh = Math.max(1, Math.floor(Math.max(1, this.height) * dpr * 0.5));
    this.bloomPass.setSize(hw, hh);
    if (this.depth) this.depth.ao.setSize(hw, hh);
  }

  setPixelRatio(dpr: number): void {
    this.composer.setPixelRatio(dpr);
    this.applyHalfResSizes();
  }

  private buildDepthPasses(): DepthPasses {
    const w = Math.max(1, this.width);
    const h = Math.max(1, this.height);
    const dpr = this.composer.renderer.getPixelRatio();
    const hw = Math.max(1, Math.floor(w * dpr * 0.5));
    const hh = Math.max(1, Math.floor(h * dpr * 0.5));
    const camera = this.renderPass.camera;
    const scene = new SceneDepthPass3D(this.scene, camera, w, h);
    const depthTexture = scene.target.depthTexture!;
    const ao = new GTAOPass(this.scene, camera, hw, hh, { depthTexture });
    const fog = new VolumetricFogPass3D(camera, depthTexture, this.beams);
    this.composer.insertPass(scene, 1);
    this.composer.insertPass(ao, 2);
    this.composer.insertPass(fog, 3);
    ao.setSize(hw, hh);
    return { scene, ao, fog };
  }

  /** Point the fog at the sun and its shadow map. */
  setSun(sun: THREE.DirectionalLight, time: number): void {
    if (this.depth?.fog.enabled) this.depth.fog.setSun(sun, time);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.composer.setSize(w, h);
    this.applyHalfResSizes();
  }

  render(camera: THREE.Camera): void {
    this.renderPass.camera = camera;
    if (this.depth) {
      const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? 1 : 0;
      this.depth.scene.camera = camera;
      this.depth.fog.camera = camera;
      this.depth.ao.camera = camera;
      if (this.depth.ao.gtaoMaterial.defines.PERSPECTIVE_CAMERA !== perspective) {
        this.depth.ao.gtaoMaterial.defines.PERSPECTIVE_CAMERA = perspective;
        this.depth.ao.gtaoMaterial.needsUpdate = true;
      }
    }
    this.composer.render();
  }

  dispose(): void {
    this.bloomPass.dispose();
    this.depth?.scene.dispose();
    this.depth?.ao.dispose();
    this.depth?.fog.dispose();
    this.composer.dispose();
  }
}

/** Build a smooth biome-colored Terrain3D heightmap mesh. */
export function buildTerrainMesh3D(cfg: Terrain3D): THREE.Mesh {
  const t = defaultTerrain3D(cfg);
  const seg = t.segments;
  const cols = seg + 1;
  const geo = new THREE.PlaneGeometry(t.width, t.depth, seg, seg);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position!;
  const heights = t.heights && t.heights.length >= cols * cols ? t.heights : null;

  for (let i = 0; i < pos.count; i++) {
    const h = heights ? (heights[i] ?? 0) : 0;
    pos.setY(i, h);
  }
  geo.computeVertexNormals();

  // Biome splat vertex colors based on altitude + slope normal!
  const norm = geo.attributes.normal!;
  const colors = new Float32Array(pos.count * 3);
  const cLow = new THREE.Color(t.lowColor);
  const cMid = new THREE.Color(t.midColor);
  const cCliff = new THREE.Color(t.cliffColor);
  const cPeak = new THREE.Color(t.peakColor);
  const cTmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const ny = norm.getY(i);
    const altT = Math.max(0, Math.min(1, y / Math.max(1, t.heightScale)));
    const slopeT = Math.max(0, Math.min(1, (0.86 - ny) * 3.8));

    if (altT < 0.45) {
      cTmp.copy(cLow).lerp(cMid, altT / 0.45);
    } else if (altT < 0.78) {
      cTmp.copy(cMid).lerp(cCliff, (altT - 0.45) / 0.33);
    } else {
      cTmp.copy(cCliff).lerp(cPeak, (altT - 0.78) / 0.22);
    }
    if (slopeT > 0.01) {
      cTmp.lerp(cCliff, slopeT);
    }
    colors[i * 3] = cTmp.r;
    colors[i * 3 + 1] = cTmp.g;
    colors[i * 3 + 2] = cTmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: t.roughness,
    metalness: 0.04,
  });
  applyMaterialRealism3D(mat, { surface: t.surface, surfaceScale: t.surfaceScale, surfaceBump: t.surfaceBump });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'Terrain3D';
  mesh.position.set(t.offsetX, t.baseY, t.offsetZ);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  return mesh;
}

export type TerrainBrushMode = 'raise' | 'lower' | 'smooth' | 'flatten';

/** Apply a smooth falloff sculpt brush to a Terrain3D heightmap array (returns updated heights array). */
export function sculptTerrainHeights(
  terrain: Terrain3D,
  worldX: number,
  worldZ: number,
  radius: number,
  strength: number,
  mode: TerrainBrushMode,
  flattenTargetY?: number,
): number[] {
  const seg = Math.max(8, terrain.segments | 0);
  const cols = seg + 1;
  const total = cols * cols;
  const heights = terrain.heights && terrain.heights.length === total ? [...terrain.heights] : new Array<number>(total).fill(0);

  const minX = terrain.offsetX - terrain.width * 0.5;
  const minZ = terrain.offsetZ - terrain.depth * 0.5;
  const cellW = terrain.width / seg;
  const cellD = terrain.depth / seg;
  const r = Math.max(0.5, radius);

  // Sample average height at brush center for flatten/smooth
  let centerAvg = flattenTargetY !== undefined ? flattenTargetY - terrain.baseY : 0;
  if (flattenTargetY === undefined && (mode === 'flatten' || mode === 'smooth')) {
    const cgx = Math.max(0, Math.min(seg, Math.round((worldX - minX) / cellW)));
    const cgz = Math.max(0, Math.min(seg, Math.round((worldZ - minZ) / cellD)));
    centerAvg = heights[cgz * cols + cgx] ?? 0;
  }

  const orig = mode === 'smooth' ? [...heights] : heights;
  for (let gz = 0; gz < cols; gz++) {
    const vz = minZ + gz * cellD;
    const dz = vz - worldZ;
    if (Math.abs(dz) > r) continue;
    for (let gx = 0; gx < cols; gx++) {
      const vx = minX + gx * cellW;
      const dx = vx - worldX;
      const dist = Math.hypot(dx, dz);
      if (dist >= r) continue;
      // Smooth cosine falloff
      const falloff = 0.5 * (1 + Math.cos((dist / r) * Math.PI));
      const idx = gz * cols + gx;
      const cur = orig[idx] ?? 0;
      if (mode === 'raise') {
        heights[idx] = Math.min(terrain.heightScale * 2, cur + strength * falloff);
      } else if (mode === 'lower') {
        heights[idx] = Math.max(-terrain.heightScale, cur - strength * falloff);
      } else if (mode === 'flatten') {
        heights[idx] = cur + (centerAvg - cur) * Math.min(1, falloff * Math.abs(strength));
      } else if (mode === 'smooth') {
        let sum = cur;
        let cnt = 1;
        for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = gx + ox;
          const nz = gz + oz;
          if (nx >= 0 && nz >= 0 && nx < cols && nz < cols) {
            sum += orig[nz * cols + nx] ?? 0;
            cnt++;
          }
        }
        const avg = sum / cnt;
        heights[idx] = cur + (avg - cur) * Math.min(1, falloff * Math.abs(strength) * 1.4);
      }
    }
  }
  return heights;
}

/** Build an animated Gerstner-ripple Fresnel 3D Water Plane. */
export function buildWaterPlane3D(cfg: Water3D, centerX = 8, centerZ = 8): THREE.Mesh {
  const w = defaultWater3D(cfg);
  const geo = new THREE.PlaneGeometry(w.width, w.depth, 48, 48);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uShallow: { value: new THREE.Color(w.color) },
      uDeep: { value: new THREE.Color(w.deepColor) },
      uOpacity: { value: w.opacity },
      uWaveHeight: { value: w.waveHeight },
      uWaveSpeed: { value: w.waveSpeed },
      uWaterImpacts: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0)) },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uWaveHeight;
      uniform float uWaveSpeed;
      varying vec3 vWorldPos;
      varying float vWave;
      void main() {
        vec3 p = position;
        float t = uTime * uWaveSpeed;
        float w1 = sin(p.x * 0.65 + t * 1.4) * cos(p.z * 0.55 + t * 1.1);
        float w2 = sin((p.x + p.z) * 1.1 - t * 1.9) * 0.45;
        p.y += (w1 + w2) * uWaveHeight;
        vWave = w1 + w2;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      uniform float uOpacity;
      uniform vec4 uWaterImpacts[8];
      varying vec3 vWorldPos;
      varying float vWave;
      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float wakeFoam = 0.0;
        vec2 ringSlope = vec2(0.0);
        for (int i = 0; i < 8; i++) {
          vec4 imp = uWaterImpacts[i];
          if (imp.w <= 0.001) continue;
          float age = uTime - imp.z;
          if (age < 0.0 || age > 2.8) continue;
          vec2 delta = vWorldPos.xz - imp.xy;
          float d = length(delta);
          float radius = age * 2.6;
          float band = exp(-abs(d - radius) * 1.35);
          float fade = exp(-age * 1.15) * imp.w;
          vec2 dir = d > 1e-4 ? delta / d : vec2(0.0);
          ringSlope += dir * cos((d - radius) * 5.2) * band * fade * 0.35;
          float core = exp(-d * 1.1) * exp(-age * 2.2) * imp.w;
          wakeFoam += core * 0.75 + band * fade * 0.45 * max(0.0, sin((d - radius) * 5.2 + 0.8));
        }
        wakeFoam = clamp(wakeFoam, 0.0, 1.0);
        vec3 n = normalize(vec3(sin(vWorldPos.x * 1.8 + uTime) * 0.14 - ringSlope.x, 1.0, cos(vWorldPos.z * 1.6 - uTime * 0.9) * 0.14 - ringSlope.y));
        float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
        vec3 base = mix(uDeep, uShallow, clamp(0.45 + vWave * 0.35 + fresnel * 0.5, 0.0, 1.0));
        float crest = smoothstep(0.85, 1.35, vWave) * 0.22;
        float spec = pow(max(dot(reflect(-normalize(vec3(0.4, 0.85, 0.35)), n), viewDir), 0.0), 40.0);
        vec3 col = mix(base + vec3(0.85, 0.95, 1.0) * (spec * 0.55 + crest), vec3(0.92, 0.98, 1.0), wakeFoam * 0.72);
        gl_FragColor = vec4(col, clamp(uOpacity + wakeFoam * 0.25, 0.0, 1.0));
      }
    `,
  });
  mat.userData.animatedShader = true;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'Water3D';
  mesh.position.set(centerX, w.levelY, centerZ);
  return mesh;
}

/** Deterministic PRNG for Scatter3D instancing. */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build a GPU InstancedMesh for `Scatter3D` (grass blades, stylized trees, rocks, crystals) — renders 1,000+ objects in 1 draw call!
 */
export function buildScatterInstanced3D(
  cfg: Scatter3D,
  originX: number,
  originY: number,
  originZ: number,
  map?: TileMap | null,
  terrain?: Terrain3D | null,
): THREE.InstancedMesh {
  const count = Math.max(1, Math.min(5000, Math.round(cfg.count)));
  let geo: THREE.BufferGeometry;
  if (cfg.kind === 'trees') {
    geo = new THREE.ConeGeometry(0.65, 2.4, 6);
    geo.translate(0, 1.2, 0);
  } else if (cfg.kind === 'rocks') {
    geo = new THREE.DodecahedronGeometry(0.42, 0);
    geo.translate(0, 0.25, 0);
  } else if (cfg.kind === 'crystals') {
    geo = new THREE.OctahedronGeometry(0.32, 0);
    geo.scale(0.6, 1.8, 0.6);
    geo.translate(0, 0.55, 0);
  } else {
    // Grass clump / blade
    geo = new THREE.ConeGeometry(0.12, 0.52, 3);
    geo.translate(0, 0.26, 0);
  }

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: cfg.kind === 'crystals' ? 0.18 : 0.8,
    metalness: cfg.kind === 'crystals' ? 0.35 : 0.04,
    emissive: cfg.kind === 'crystals' ? cfg.color : 0x000000,
    emissiveIntensity: cfg.kind === 'crystals' ? 0.45 : 0,
    flatShading: true,
  });

  const inst = new THREE.InstancedMesh(geo, mat, count);
  inst.castShadow = cfg.castShadow;
  inst.receiveShadow = true;

  const rand = mulberry32(cfg.seed || 1337);
  const dummy = new THREE.Object3D();
  const c1 = new THREE.Color(cfg.color);
  const c2 = new THREE.Color(cfg.secondaryColor);
  const cMix = new THREE.Color();

  for (let i = 0; i < count; i++) {
    const lx = (rand() - 0.5) * cfg.areaW;
    const lz = (rand() - 0.5) * cfg.areaD;
    const wx = originX + lx;
    const wz = originZ + lz;
    const ly = cfg.snapToGround ? sampleWorldGroundY(wx, wz, map, terrain, originY) - originY : 0;
    const sc = cfg.minScale + rand() * Math.max(0.01, cfg.maxScale - cfg.minScale);

    dummy.position.set(lx, ly, lz);
    dummy.rotation.set((rand() - 0.5) * 0.15, rand() * Math.PI * 2, (rand() - 0.5) * 0.15);
    dummy.scale.set(sc, sc * (0.85 + rand() * 0.35), sc);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);

    cMix.copy(c1).lerp(c2, rand());
    inst.setColorAt(i, cMix);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  return inst;
}

/** Build a wireframe debug helper for Collider3D (green = solid, amber = trigger). */
export function buildColliderHelper3D(col: Collider3D): THREE.LineSegments {
  let geo: THREE.BufferGeometry;
  if (col.shape === 'sphere') {
    geo = new THREE.SphereGeometry(Math.max(0.05, col.radius || 0.5), 12, 8);
  } else if (col.shape === 'capsule' || col.shape === 'cylinder') {
    const r = Math.max(0.05, col.radius || 0.4);
    const h = Math.max(r * 2, col.height || 1.75);
    geo = new THREE.CylinderGeometry(r, r, h, 10, 1);
  } else {
    geo = new THREE.BoxGeometry(Math.max(0.05, col.w || 1), Math.max(0.05, col.h || 1), Math.max(0.05, col.d || 1));
  }
  const edges = new THREE.EdgesGeometry(geo);
  geo.dispose();
  const mat = new THREE.LineBasicMaterial({
    color: col.isTrigger ? 0xf59e0b : 0x22c55e,
    transparent: true,
    opacity: 0.85,
  });
  const lines = new THREE.LineSegments(edges, mat);
  lines.position.set(col.offsetX || 0, col.offsetY || 0, col.offsetZ || 0);
  return lines;
}

/** Build a lightweight wireframe helper for a 3D Light or Camera gizmo in the editor viewport. */
export function buildLightHelper3D(light: Light3D): THREE.Object3D {
  const g = new THREE.Group();
  const mat = new THREE.LineBasicMaterial({ color: light.color || 0xfde047, transparent: true, opacity: 0.85 });
  const sphere = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.OctahedronGeometry(0.28, 0)), mat);
  sphere.position.y = 0.5;
  g.add(sphere);
  if (light.kind === 'spot') {
    const cone = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.ConeGeometry(0.7, 1.8, 8)), mat);
    cone.position.set(0, -0.4, 0);
    g.add(cone);
  }
  return g;
}

export function buildCameraGizmo3D(_cam: Camera3D): THREE.Object3D {
  const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9 });
  const cone = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.ConeGeometry(0.45, 0.9, 4)), mat);
  cone.rotation.x = Math.PI / 2;
  cone.rotation.z = Math.PI / 4;
  cone.position.set(0, 0.4, -0.45);
  return cone;
}

/** Build a wireframe debug overlay showing walkable NavMesh3D cells and edges. */
export function buildNavMeshHelper3D(nav: NavMesh3D): THREE.LineSegments {
  const verts: number[] = [];
  for (const n of nav.nodes) {
    if (!n.walkable) continue;
    for (const nbId of n.neighbors) {
      if (nbId <= n.id) continue;
      const nb = nav.nodes[nbId]!;
      verts.push(n.x, n.y + 0.08, n.z, nb.x, nb.y + 0.08, nb.z);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  const mat = new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.65 });
  return new THREE.LineSegments(geo, mat);
}
