import * as THREE from 'three';
import { compositeFrame, findClip, sampleClip, type SpriteData } from '../sprites';
import type { Sprite3D } from './types';

export type SpriteLookupFn = (name: string) => SpriteData | undefined;

const _bakedCache = new WeakMap<SpriteData, Map<string, THREE.DataTexture>>();

/**
 * Bake one frame of a Tilewright Sprite Studio asset (pixel layers + vector shapes) into a cached Three.js DataTexture.
 * Uses a WeakMap keyed on the SpriteData object so live edits in Sprite Studio invalidate automatically!
 */
export function bakeSpriteFrameTexture(sprite: SpriteData, frameIndex: number, pixelArt = true): THREE.DataTexture {
  const safeFrame = Math.max(0, Math.min(Math.max(0, sprite.frames.length - 1), frameIndex | 0));
  let map = _bakedCache.get(sprite);
  if (!map) {
    map = new Map();
    _bakedCache.set(sprite, map);
  }
  const key = `${safeFrame}:${pixelArt ? 'px' : 'sm'}`;
  const cached = map.get(key);
  if (cached) return cached;

  const rgba = compositeFrame(sprite, safeFrame);
  // Copy into a flipped Y-bottom-up buffer (or use flipY=true on DataTexture)
  const tex = new THREE.DataTexture(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength), sprite.width, sprite.height, THREE.RGBAFormat);
  tex.flipY = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = pixelArt ? THREE.NearestFilter : THREE.LinearMipmapLinearFilter;
  tex.magFilter = pixelArt ? THREE.NearestFilter : THREE.LinearFilter;
  tex.generateMipmaps = !pixelArt;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;

  map.set(key, tex);
  return tex;
}

/** Bake a crisp pixel-art placeholder texture when a Sprite3D has no sprite assigned yet. */
let _fallbackCardTex: THREE.DataTexture | null = null;
function getFallbackSpriteTexture(): THREE.DataTexture {
  if (_fallbackCardTex) return _fallbackCardTex;
  const w = 16;
  const h = 16;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      const head = y >= 2 && y <= 6 && x >= 5 && x <= 10;
      const body = y >= 7 && y <= 13 && x >= 4 && x <= 11;
      const eye = y === 4 && (x === 6 || x === 9);
      if (eye) {
        data[idx] = 15; data[idx + 1] = 23; data[idx + 2] = 42; data[idx + 3] = 255;
      } else if (head) {
        data[idx] = 246; data[idx + 1] = 207; data[idx + 2] = 179; data[idx + 3] = 255;
      } else if (body) {
        data[idx] = 56; data[idx + 1] = 189; data[idx + 2] = 248; data[idx + 3] = 255;
      } else if (border) {
        data[idx] = 148; data[idx + 1] = 163; data[idx + 2] = 184; data[idx + 3] = 140;
      } else {
        data[idx + 3] = 0;
      }
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.flipY = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  _fallbackCardTex = tex;
  return tex;
}

const _camWorldPos = new THREE.Vector3();
const _objWorldPos = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const _parentQuat = new THREE.Quaternion();

/**
 * Live 3D Visual for a 2D Sprite Studio asset (`Sprite3D`).
 * Supports HD-2D Y-Billboards, Full Billboards, 2.5D Side-Scroller Cards, Ground Decals,
 * real 3D lighting + silhouette cutout shadows, crisp pixel-art filtering, and live clip playback!
 */
export class Sprite3DVisual {
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh;
  private geo: THREE.PlaneGeometry;
  private mat: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
  private depthMat: THREE.MeshDepthMaterial;
  private animMs = 0;
  private lastSig = '';
  private lastTex: THREE.Texture | null = null;
  private lastW = 1.5;
  private lastH = 1.5;

  constructor(entityId: number) {
    this.geo = new THREE.PlaneGeometry(1.5, 1.5);
    this.mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.0,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
    });
    this.depthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      alphaTest: 0.35,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.customDepthMaterial = this.depthMat;
    this.mesh.position.y = 0.75;
    this.mesh.userData = { entityId };
    this.group.userData = { entityId };
    this.group.add(this.mesh);
  }

  update(
    cfg: Sprite3D,
    dt: number,
    camera: THREE.Camera,
    lookupSprite?: SpriteLookupFn,
  ): void {
    this.group.visible = cfg.visible !== false;
    if (!this.group.visible) return;

    if (cfg.playing) {
      this.animMs += dt * 1000 * (cfg.playbackSpeed || 1);
    }

    const spriteData = cfg.spriteAsset ? lookupSprite?.(cfg.spriteAsset) : undefined;

    // Determine current animation frame & automatic flip from Sprite Studio clips
    let frameIndex = 0;
    let clipFlipX = false;
    if (spriteData) {
      const clip = cfg.clip ? findClip(spriteData, cfg.clip) : spriteData.clips[0];
      if (clip) {
        const sampled = sampleClip(spriteData, clip, cfg.facing ?? 2, this.animMs);
        frameIndex = sampled.frame;
        clipFlipX = sampled.flip;
      } else if (spriteData.frames.length > 1) {
        frameIndex = Math.floor(this.animMs / 150) % spriteData.frames.length;
      }
    }

    const tex = spriteData
      ? bakeSpriteFrameTexture(spriteData, frameIndex, cfg.pixelArt !== false)
      : getFallbackSpriteTexture();

    // Compute world dimensions (preserving sprite aspect ratio when width === 0)
    const h = Math.max(0.05, cfg.height || 1.5);
    const aspect = spriteData ? spriteData.width / Math.max(1, spriteData.height) : 1;
    const w = cfg.width && cfg.width > 0 ? cfg.width : h * aspect;

    if (Math.abs(w - this.lastW) > 0.002 || Math.abs(h - this.lastH) > 0.002) {
      this.geo.dispose();
      this.geo = new THREE.PlaneGeometry(w, h);
      this.mesh.geometry = this.geo;
      this.lastW = w;
      this.lastH = h;
    }

    // Rebuild material only when lit/transparent mode switches
    const wantTransparent = (cfg.opacity ?? 1) < 0.999;
    const matSig = `${cfg.lit ? 'lit' : 'unlit'}|${wantTransparent ? 'tr' : 'op'}`;
    if (matSig !== this.lastSig) {
      this.lastSig = matSig;
      this.mat.dispose();
      this.mat = cfg.lit
        ? new THREE.MeshStandardMaterial({
            color: cfg.tint ?? 0xffffff,
            roughness: 0.85,
            metalness: 0.02,
            alphaTest: wantTransparent ? 0.02 : 0.35,
            transparent: wantTransparent,
            depthWrite: !wantTransparent,
            opacity: cfg.opacity ?? 1,
            side: THREE.DoubleSide,
          })
        : new THREE.MeshBasicMaterial({
            color: cfg.tint ?? 0xffffff,
            alphaTest: wantTransparent ? 0.02 : 0.35,
            transparent: wantTransparent,
            depthWrite: !wantTransparent,
            opacity: cfg.opacity ?? 1,
            side: THREE.DoubleSide,
          });
      this.mesh.material = this.mat;
      this.lastTex = null;
    }

    this.mat.color.setHex(cfg.tint ?? 0xffffff);
    this.mat.opacity = cfg.opacity ?? 1;
    if (this.mat instanceof THREE.MeshStandardMaterial) {
      if ((cfg.emissiveIntensity ?? 0) > 0.01) {
        this.mat.emissive.setHex(cfg.tint ?? 0xffffff);
        this.mat.emissiveIntensity = cfg.emissiveIntensity;
        this.mat.emissiveMap = tex;
      } else {
        this.mat.emissiveIntensity = 0;
        this.mat.emissiveMap = null;
      }
    }

    if (this.lastTex !== tex) {
      this.lastTex = tex;
      this.mat.map = tex;
      this.mat.needsUpdate = true;
      this.depthMat.map = tex;
      this.depthMat.needsUpdate = true;
    }

    // Apply horizontal / vertical flip via mesh scale sign (doesn't mutate shared DataTexture!)
    const flipX = Boolean(cfg.flipX) !== clipFlipX;
    const flipY = Boolean(cfg.flipY);
    this.mesh.scale.set(flipX ? -1 : 1, flipY ? -1 : 1, 1);

    this.mesh.castShadow = cfg.castShadow !== false && cfg.mode !== 'groundDecal';
    this.mesh.receiveShadow = cfg.receiveShadow !== false;

    const dOff = cfg.depthOffset || 0;
    if (cfg.mode === 'groundDecal') {
      this.mesh.rotation.set(-Math.PI / 2, 0, 0);
      this.mesh.position.set(0, 0.025 + dOff, 0);
    } else if (cfg.mode === 'card') {
      this.mesh.rotation.set(0, 0, 0);
      this.mesh.position.set(0, h * 0.5, dOff);
    } else if (cfg.mode === 'billboard') {
      this.mesh.position.set(0, h * 0.5, dOff);
      this.group.getWorldQuaternion(_parentQuat);
      camera.getWorldQuaternion(_camQuat);
      this.mesh.quaternion.copy(_parentQuat).invert().multiply(_camQuat);
    } else {
      // 'billboardY' — HD-2D upright billboard facing the camera around Y!
      this.mesh.position.set(0, h * 0.5, dOff);
      camera.getWorldPosition(_camWorldPos);
      this.group.getWorldPosition(_objWorldPos);
      const worldYaw = Math.atan2(_camWorldPos.x - _objWorldPos.x, _camWorldPos.z - _objWorldPos.z);
      this.group.getWorldQuaternion(_parentQuat);
      _camQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), worldYaw);
      this.mesh.quaternion.copy(_parentQuat).invert().multiply(_camQuat);
    }
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
    this.depthMat.dispose();
  }
}
