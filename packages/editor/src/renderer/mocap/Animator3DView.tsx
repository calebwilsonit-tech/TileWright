import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  ANIMATION_TEMPLATES,
  AVATAR_PRESETS,
  POSE_PRESETS,
  ProceduralHumanoidAvatar,
  cloneEulerPose,
  emptyEulerPose,
  eulerPoseToHumanoidPose,
  humanoidPoseToEulerPose,
  keyframesToMocapClip,
  mirrorEulerPose,
  mocapHub,
  sampleMocapClip,
  type EulerPose,
  type HumanoidBoneName,
  type Keyframe3D,
  type Vec3Deg,
} from '@tilewright/runtime';
import { store } from '../app/store';

type BoneGroupId = 'rightArm' | 'leftArm' | 'torsoHead' | 'rightLeg' | 'leftLeg' | 'hipsFace';
type HandPropKind = 'none' | 'pistol' | 'rifle' | 'sword';

const BONE_GROUPS: Record<BoneGroupId, { label: string; bones: { id: HumanoidBoneName; label: string }[] }> = {
  rightArm: {
    label: 'Right Arm',
    bones: [
      { id: 'rightUpperArm', label: 'R Shoulder / Upper Arm' },
      { id: 'rightLowerArm', label: 'R Elbow / Forearm' },
      { id: 'rightHand', label: 'R Wrist / Hand' },
    ],
  },
  leftArm: {
    label: 'Left Arm',
    bones: [
      { id: 'leftUpperArm', label: 'L Shoulder / Upper Arm' },
      { id: 'leftLowerArm', label: 'L Elbow / Forearm' },
      { id: 'leftHand', label: 'L Wrist / Hand' },
    ],
  },
  torsoHead: {
    label: 'Head & Torso',
    bones: [
      { id: 'head', label: 'Head' },
      { id: 'neck', label: 'Neck' },
      { id: 'chest', label: 'Chest' },
      { id: 'spine', label: 'Spine' },
      { id: 'hips', label: 'Hips Rotation' },
    ],
  },
  rightLeg: {
    label: 'Right Leg',
    bones: [
      { id: 'rightUpperLeg', label: 'R Hip / Thigh' },
      { id: 'rightLowerLeg', label: 'R Knee / Shin' },
      { id: 'rightFoot', label: 'R Ankle / Foot' },
    ],
  },
  leftLeg: {
    label: 'Left Leg',
    bones: [
      { id: 'leftUpperLeg', label: 'L Hip / Thigh' },
      { id: 'leftLowerLeg', label: 'L Knee / Shin' },
      { id: 'leftFoot', label: 'L Ankle / Foot' },
    ],
  },
  hipsFace: {
    label: 'Body & Face',
    bones: [],
  },
};

function buildHandProp(kind: HandPropKind): THREE.Group | null {
  if (kind === 'none') return null;
  const g = new THREE.Group();
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.75 });
  const gripMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.75, metalness: 0.1 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.6, roughness: 0.25, metalness: 0.5 });

  if (kind === 'pistol') {
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.22, 0.055), darkMetal);
    barrel.position.set(0, -0.09, 0.08);
    barrel.rotation.x = Math.PI * 0.5;
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.11, 0.045), gripMat);
    grip.position.set(0, -0.04, 0.0);
    g.add(barrel, grip);
  } else if (kind === 'rifle') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.52, 0.07), darkMetal);
    body.position.set(0, -0.22, 0.06);
    body.rotation.x = Math.PI * 0.5;
    const sight = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.12, 0.03), accentMat);
    sight.position.set(0, -0.14, 0.11);
    sight.rotation.x = Math.PI * 0.5;
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.12, 0.048), gripMat);
    grip.position.set(0, -0.04, 0.0);
    g.add(body, sight, grip);
  } else if (kind === 'sword') {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.78, 0.065), accentMat);
    blade.position.set(0, -0.44, 0.03);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 0.05), darkMetal);
    guard.position.set(0, -0.08, 0.03);
    const hilt = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.16, 10), gripMat);
    hilt.position.set(0, 0.0, 0.03);
    g.add(blade, guard, hilt);
  }
  return g;
}

/**
 * No-Code 3D Pose & Keyframe Animation Studio for Tilewright 3D.
 * Create custom 3D animations (Aim Gun, Rifle Recoil, Sword Slash, Walk, Idle, Crouch, etc.)
 * using simple limb sliders, 1-click pose presets, or stamping live webcam mocap poses into keyframes!
 * Saves directly as standard `.mocap.json` clips playable by any 3D character, Event Sheet, or Script.
 */
export function Animator3DView() {
  const hostRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<ProceduralHumanoidAvatar | null>(null);
  const propRef = useRef<THREE.Group | null>(null);

  const [animName, setAnimName] = useState('aim-rifle');
  const [loop, setLoop] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [avatarPreset, setAvatarPreset] = useState('cyber');
  const [handProp, setHandProp] = useState<HandPropKind>('rifle');
  const [boneGroup, setBoneGroup] = useState<BoneGroupId>('rightArm');

  const [keyframes, setKeyframes] = useState<Keyframe3D[]>(() =>
    ANIMATION_TEMPLATES.aimFireRifle!.keyframes.map((k) => ({ ...k, pose: cloneEulerPose(k.pose) })),
  );
  const [selectedKfId, setSelectedKfId] = useState<string>('k1');
  const [playing, setPlaying] = useState(false);
  const [playTime, setPlayTime] = useState(0);

  const compiledClip = useMemo(
    () => keyframesToMocapClip(animName, keyframes, { fps: 30, loop }),
    [animName, keyframes, loop],
  );

  const selectedKf = keyframes.find((k) => k.id === selectedKfId) ?? keyframes[0]!;
  const playingRef = useRef(false);
  playingRef.current = playing;
  const clipRef = useRef(compiledClip);
  clipRef.current = compiledClip;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const playTimeRef = useRef(playTime);
  playTimeRef.current = playTime;

  // Mount Three.js 3D Animation Stage
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setSize(Math.max(1, host.clientWidth), Math.max(1, host.clientHeight), false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f172a);
    scene.fog = new THREE.Fog(0x0f172a, 8, 22);

    const camera = new THREE.PerspectiveCamera(42, Math.max(1, host.clientWidth) / Math.max(1, host.clientHeight), 0.1, 60);
    camera.position.set(1.6, 1.5, 3.0);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.target.set(0, 1.05, 0);
    orbit.update();

    scene.add(new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.9));
    const key = new THREE.DirectionalLight(0xfff7ed, 1.85);
    key.position.set(2.5, 4.5, 3.5);
    key.castShadow = true;
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x38bdf8, 1.15);
    rim.position.set(-2.5, 3, -3);
    scene.add(rim);

    const floor = new THREE.Mesh(
      new THREE.CylinderGeometry(2.4, 2.6, 0.08, 36),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.72, metalness: 0.12 }),
    );
    floor.position.y = -0.04;
    floor.receiveShadow = true;
    scene.add(floor);
    scene.add(new THREE.GridHelper(10, 20, 0x38bdf8, 0x1e293b));

    const avatar = new ProceduralHumanoidAvatar(AVATAR_PRESETS[avatarPreset]?.appearance);
    scene.add(avatar.root);
    avatarRef.current = avatar;

    // Attach optional hand preview prop (Pistol / Rifle / Sword) onto rightHand bone
    const rHand = avatar.root.getObjectByName('rightHand');
    const prop = buildHandProp(handProp);
    if (rHand && prop) {
      rHand.add(prop);
      propRef.current = prop;
    }

    const ro = new ResizeObserver(() => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w > 0 && h > 0) {
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
    });
    ro.observe(host);

    let raf = 0;
    let prev = performance.now();
    let lastUi = 0;
    const tick = (now: number): void => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - prev) / 1000);
      prev = now;

      if (playingRef.current) {
        const clip = clipRef.current;
        const dur = Math.max(0.05, clip.duration);
        let nextT = playTimeRef.current + dt * speedRef.current;
        if (clip.loop) nextT = ((nextT % dur) + dur) % dur;
        else if (nextT >= dur) {
          nextT = dur;
          setPlaying(false);
        }
        playTimeRef.current = nextT;
        avatar.applyPose(sampleMocapClip(clip, nextT, clip.loop));
        if (now - lastUi > 45) {
          lastUi = now;
          setPlayTime(nextT);
        }
      }
      orbit.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      orbit.dispose();
      propRef.current = null;
      avatar.dispose();
      avatarRef.current = null;
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [avatarPreset, handProp]);

  // Apply selected keyframe pose immediately when editing
  useEffect(() => {
    if (!playing && selectedKf && avatarRef.current) {
      avatarRef.current.applyPose(eulerPoseToHumanoidPose(selectedKf.pose));
    }
  }, [selectedKf, playing, avatarPreset, handProp]);

  const mutateSelectedPose = (fn: (pose: EulerPose) => void): void => {
    setPlaying(false);
    setKeyframes((prev) =>
      prev.map((k) => {
        if (k.id !== selectedKf.id) return k;
        const copy = cloneEulerPose(k.pose);
        fn(copy);
        return { ...k, pose: copy };
      }),
    );
  };

  const setBoneAxis = (bone: HumanoidBoneName, axis: 0 | 1 | 2, val: number): void => {
    mutateSelectedPose((p) => {
      const cur: Vec3Deg = p.bones[bone] ? ([...p.bones[bone]!] as Vec3Deg) : [0, 0, 0];
      cur[axis] = val;
      p.bones[bone] = cur;
    });
  };

  const addKeyframe = (): void => {
    const maxT = keyframes.reduce((m, k) => Math.max(m, k.t), 0);
    const id = `k${Date.now().toString(36)}`;
    const next: Keyframe3D = {
      id,
      t: Math.round((maxT + 0.35) * 100) / 100,
      label: `Pose ${keyframes.length + 1}`,
      pose: cloneEulerPose(selectedKf.pose),
    };
    setKeyframes((prev) => [...prev, next]);
    setSelectedKfId(id);
  };

  const deleteSelectedKeyframe = (): void => {
    if (keyframes.length <= 1) return;
    const remaining = keyframes.filter((k) => k.id !== selectedKf.id);
    setKeyframes(remaining);
    setSelectedKfId(remaining[0]!.id);
  };

  const stampWebcamPose = (): void => {
    const f = mocapHub.latestFrame;
    if (!f) {
      store.notify('warn', 'Start your Webcam (or Demo Mode) in AI Mocap first, strike a pose, then click Stamp Webcam Pose!');
      return;
    }
    const euler = humanoidPoseToEulerPose(f.pose);
    mutateSelectedPose((p) => {
      p.bones = euler.bones;
      p.hipsOffset = euler.hipsOffset;
      p.blendshapes = euler.blendshapes;
    });
    store.notify('info', 'Stamped your live webcam pose into this keyframe! You can now fine-tune any joint with the sliders.');
  };

  const loadTemplate = (key: string): void => {
    const tpl = ANIMATION_TEMPLATES[key];
    if (!tpl) return;
    setPlaying(false);
    setAnimName(key);
    setLoop(tpl.loop);
    const kfs = tpl.keyframes.map((k, i) => ({ ...k, id: `k${i + 1}`, pose: cloneEulerPose(k.pose) }));
    setKeyframes(kfs);
    setSelectedKfId(kfs[0]!.id);
    setPlayTime(0);
    if (key === 'aimFireRifle') setHandProp('rifle');
    else if (key === 'swordCombo') setHandProp('sword');
    else setHandProp('none');
  };

  const saveAnimation = async (): Promise<void> => {
    await store.saveMocapClip(compiledClip);
  };

  const putAnimationInGame = async (): Promise<void> => {
    const saved = await store.saveMocapClip(compiledClip);
    if (saved) {
      store.attachMocapToSelection({ source: 'clip', clipName: saved.name });
    }
  };

  const scrub = (t: number): void => {
    setPlaying(false);
    setPlayTime(t);
    if (avatarRef.current) {
      avatarRef.current.applyPose(sampleMocapClip(compiledClip, t, loop));
    }
  };

  return (
    <div
      data-testid="animator-3d-view"
      style={{
        flex: 1,
        display: 'grid',
        gridTemplateColumns: '275px 1fr 315px',
        gap: 10,
        padding: 10,
        overflow: 'hidden',
        background: 'var(--bg, #0d1117)',
        color: 'var(--fg, #e2e8f0)',
      }}
    >
      {/* LEFT: Animation Templates & 1-Click Pose Presets */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', paddingRight: 4 }}>
        <fieldset style={{ margin: 0 }}>
          <legend>🎬 Starter 3D Animations</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {Object.entries(ANIMATION_TEMPLATES).map(([k, tpl]) => (
              <button key={k} style={{ textAlign: 'left', fontSize: 12 }} onClick={() => loadTemplate(k)}>
                {tpl.label}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset style={{ margin: 0 }}>
          <legend>⚡ Stamp Pose onto Keyframe</legend>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
            {Object.entries(POSE_PRESETS).map(([k, p]) => (
              <button
                key={k}
                style={{ fontSize: 11.5, textAlign: 'left', padding: '5px 7px' }}
                onClick={() =>
                  mutateSelectedPose((target) => {
                    const c = cloneEulerPose(p.pose);
                    target.bones = c.bones;
                    target.hipsOffset = c.hipsOffset;
                    target.blendshapes = c.blendshapes;
                  })
                }
              >
                {p.icon} {p.label}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset style={{ margin: 0 }}>
          <legend>🎥 Webcam &amp; Pose Tools</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <button data-testid="btn-stamp-webcam" className="primary" onClick={stampWebcamPose}>
              📸 Stamp Live Webcam Pose
            </button>
            <div style={{ display: 'flex', gap: 5 }}>
              <button style={{ flex: 1 }} onClick={() => mutateSelectedPose((p) => Object.assign(p, mirrorEulerPose(p)))}>
                ⇄ Mirror L ↔ R
              </button>
              <button style={{ flex: 1 }} onClick={() => mutateSelectedPose((p) => Object.assign(p, emptyEulerPose()))}>
                ↺ Reset T/Idle
              </button>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              Tip: Strike a pose in front of your webcam, click <strong>Stamp Live Webcam Pose</strong>, then clean up any joint with the sliders for zero-jitter game animations!
            </p>
          </div>
        </fieldset>
      </div>

      {/* CENTER: Live 3D Stage + Keyframe Timeline */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 14.5 }}>🎬 3D Keyframe Animator</strong>
          <select value={avatarPreset} onChange={(e) => setAvatarPreset(e.target.value)} style={{ fontSize: 12 }}>
            {Object.entries(AVATAR_PRESETS).map(([k, p]) => (
              <option key={k} value={k}>{p.label}</option>
            ))}
          </select>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            Hand Prop:
            <select value={handProp} onChange={(e) => setHandProp(e.target.value as HandPropKind)} style={{ fontSize: 12 }}>
              <option value="none">None</option>
              <option value="pistol">🔫 Pistol</option>
              <option value="rifle">🎯 Rifle</option>
              <option value="sword">⚔️ Sword</option>
            </select>
          </label>
          <span style={{ flex: 1 }} />
          <input
            data-testid="input-anim-name"
            type="text"
            value={animName}
            onChange={(e) => setAnimName(e.target.value)}
            placeholder="Animation name..."
            style={{ width: 140 }}
          />
          <button data-testid="btn-save-anim3d" onClick={() => void saveAnimation()}>
            💾 Save Clip
          </button>
          <button className="primary" onClick={() => void putAnimationInGame()}>
            🎮 Put in Game
          </button>
        </div>

        <div
          ref={hostRef}
          style={{ flex: 1, minHeight: 280, borderRadius: 10, overflow: 'hidden', border: '1px solid #334155' }}
        />

        {/* Keyframe Timeline */}
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--bg-2, #161b22)', border: '1px solid var(--line, #2a3240)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button data-testid="btn-anim-play" className="primary" onClick={() => setPlaying((p) => !p)}>
              {playing ? '❚❚ Pause' : '▶ Play'}
            </button>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
              Loop
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              Speed
              <input
                type="number"
                min={0.2}
                max={3}
                step={0.1}
                value={speed}
                onChange={(e) => setSpeed(Math.max(0.1, Number(e.target.value) || 1))}
                style={{ width: 52 }}
              />
            </label>
            <span style={{ flex: 1 }} />
            <button data-testid="btn-add-keyframe" onClick={addKeyframe}>
              + Add Keyframe
            </button>
            <button disabled={keyframes.length <= 1} onClick={deleteSelectedKeyframe}>
              Delete Key
            </button>
          </div>

          {/* Scrubber */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12, minWidth: 82, fontVariantNumeric: 'tabular-nums' }}>
              {playTime.toFixed(2)}s / {compiledClip.duration.toFixed(2)}s
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(0.05, compiledClip.duration)}
              step={0.01}
              value={playTime}
              onChange={(e) => scrub(Number(e.target.value))}
              style={{ flex: 1 }}
            />
          </div>

          {/* Keyframe Pills */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {[...keyframes]
              .sort((a, b) => a.t - b.t)
              .map((kf) => {
                const active = kf.id === selectedKf.id;
                return (
                  <button
                    key={kf.id}
                    className={active ? 'primary' : ''}
                    style={{ fontSize: 11.5, padding: '3px 8px' }}
                    onClick={() => {
                      setPlaying(false);
                      setSelectedKfId(kf.id);
                      setPlayTime(kf.t);
                    }}
                  >
                    ◆ {kf.label} ({kf.t.toFixed(2)}s)
                  </button>
                );
              })}
          </div>

          {/* Selected Keyframe Metadata */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              Label:
              <input
                type="text"
                value={selectedKf.label}
                style={{ width: 130 }}
                onChange={(e) => {
                  const val = e.target.value;
                  setKeyframes((prev) => prev.map((k) => (k.id === selectedKf.id ? { ...k, label: val } : k)));
                }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              Time (s):
              <input
                type="number"
                min={0}
                max={30}
                step={0.05}
                value={selectedKf.t}
                style={{ width: 68 }}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  setKeyframes((prev) => prev.map((k) => (k.id === selectedKf.id ? { ...k, t: val } : k)));
                }}
              />
            </label>
          </div>
        </div>
      </div>

      {/* RIGHT: Easy Limb Pitch / Yaw / Roll Sliders & Face Expressions */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto', paddingRight: 4 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {(Object.entries(BONE_GROUPS) as [BoneGroupId, { label: string }][]).map(([gid, g]) => (
            <button
              key={gid}
              className={boneGroup === gid ? 'primary small' : 'small'}
              onClick={() => setBoneGroup(gid)}
            >
              {g.label}
            </button>
          ))}
        </div>

        {boneGroup !== 'hipsFace' ? (
          BONE_GROUPS[boneGroup].bones.map((b) => {
            const deg = selectedKf.pose.bones[b.id] ?? [0, 0, 0];
            return (
              <fieldset key={b.id} style={{ margin: 0 }}>
                <legend style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span>{b.label}</span>
                  <button
                    className="small"
                    style={{ fontSize: 10, padding: '0 5px' }}
                    onClick={() => mutateSelectedPose((p) => (p.bones[b.id] = [0, 0, 0]))}
                  >
                    Reset
                  </button>
                </legend>
                {(['Forward / Back (X)', 'Turn / Twist (Y)', 'Side Raise (Z)'] as const).map((axisLabel, idx) => (
                  <label key={axisLabel} className="field" style={{ marginBottom: 4 }}>
                    <span style={{ fontSize: 11.5 }}>
                      {axisLabel}: <strong>{deg[idx as 0 | 1 | 2]}°</strong>
                    </span>
                    <input
                      type="range"
                      min={-165}
                      max={165}
                      step={1}
                      value={deg[idx as 0 | 1 | 2]}
                      onChange={(e) => setBoneAxis(b.id, idx as 0 | 1 | 2, Number(e.target.value))}
                    />
                  </label>
                ))}
              </fieldset>
            );
          })
        ) : (
          <>
            <fieldset style={{ margin: 0 }}>
              <legend>Body Height &amp; Lean Offset</legend>
              {(['Side (X)', 'Height / Crouch (Y)', 'Forward / Back (Z)'] as const).map((lbl, idx) => (
                <label key={lbl} className="field">
                  <span>
                    {lbl}: <strong>{selectedKf.pose.hipsOffset[idx as 0 | 1 | 2].toFixed(2)}m</strong>
                  </span>
                  <input
                    type="range"
                    min={-0.6}
                    max={0.6}
                    step={0.02}
                    value={selectedKf.pose.hipsOffset[idx as 0 | 1 | 2]}
                    onChange={(e) =>
                      mutateSelectedPose((p) => {
                        p.hipsOffset[idx as 0 | 1 | 2] = Number(e.target.value);
                      })
                    }
                  />
                </label>
              ))}
            </fieldset>

            <fieldset style={{ margin: 0 }}>
              <legend>Facial Expression for Keyframe</legend>
              {[
                { key: 'mouthSmileLeft', label: 'Smile', mirrorKey: 'mouthSmileRight' },
                { key: 'jawOpen', label: 'Mouth Open / Shout' },
                { key: 'browDownLeft', label: 'Focused / Angry Brows', mirrorKey: 'browDownRight' },
                { key: 'browInnerUp', label: 'Surprised / Raised Brows' },
                { key: 'eyeBlinkLeft', label: 'Left Eye Blink / Wink' },
                { key: 'eyeBlinkRight', label: 'Right Eye Blink / Wink' },
              ].map((expr) => {
                const v = selectedKf.pose.blendshapes[expr.key] ?? 0;
                return (
                  <label key={expr.key} className="field">
                    <span>
                      {expr.label}: <strong>{Math.round(v * 100)}%</strong>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={v}
                      onChange={(e) => {
                        const nv = Number(e.target.value);
                        mutateSelectedPose((p) => {
                          p.blendshapes[expr.key] = nv;
                          if (expr.mirrorKey) p.blendshapes[expr.mirrorKey] = nv;
                        });
                      }}
                    />
                  </label>
                );
              })}
            </fieldset>
          </>
        )}
      </div>
    </div>
  );
}
