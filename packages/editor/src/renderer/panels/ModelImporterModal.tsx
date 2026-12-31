import { ModalBackdrop } from '../components/ModalBackdrop';
import { LocalModels } from './LocalModels';
import { useEffect, useState } from 'react';
import { AVATAR_PRESETS, C3D, makeMesh3D, type HumanoidAppearance } from '@tilewright/runtime';
import { api } from '../project/api';
import { store, useApp } from '../app/store';
import { Icon } from '../components/Icons';

interface MakerCard {
  name: string;
  tag: string;
  desc: string;
  how: string;
  url: string;
}

const AI_MODEL_MAKERS: MakerCard[] = [
  {
    name: 'Ready Player Me',
    tag: 'Selfie → Full 3D Avatar (Best for Mocap)',
    desc: 'Take a selfie and generate a fully rigged 3D avatar in ~30 seconds.',
    how: 'Copy your avatar .glb link and paste it in the "URL / Drop" tab — Tilewright 3D automatically requests all 52 ARKit face blendshapes!',
    url: 'https://readyplayer.me/avatar',
  },
  {
    name: 'Avaturn',
    tag: 'Realistic Selfie → Rigged .GLB',
    desc: 'Turns 3 quick selfies into a lifelike full-body 3D character with facial blendshapes.',
    how: 'Export as .glb, then drag & drop the file straight onto the 3D Viewport.',
    url: 'https://avaturn.me',
  },
  {
    name: 'Meshy AI',
    tag: 'Text / Photo → 3D Model + Auto-Rig',
    desc: 'Generate stylized or realistic 3D characters, monsters, props, and buildings with AI.',
    how: 'Download as .glb (enable Auto-Rig for characters) and drop into Tilewright 3D.',
    url: 'https://www.meshy.ai',
  },
  {
    name: 'Tripo3D',
    tag: 'Fast Image / Prompt → 3D .GLB',
    desc: 'Generate clean game-ready 3D meshes and rigged characters from a photo or prompt.',
    how: 'Download .glb and drop it directly onto the 3D Viewport.',
    url: 'https://www.tripo3d.ai',
  },
  {
    name: 'Hyper3D Rodin',
    tag: 'High-Detail AI 3D Generator',
    desc: 'High-detail AI 3D character and prop generation from single images or text.',
    how: 'Export as .glb and drop in Tilewright 3D — use our Face Count slider to optimize polys!',
    url: 'https://hyper3d.ai',
  },
  {
    name: 'Poly Pizza',
    tag: 'Free CC0 Low-Poly 3D Models',
    desc: 'Thousands of free, lightweight .glb models (trees, cars, castles, characters).',
    how: 'Download any .glb (or copy its download link) and drop/paste into Tilewright 3D.',
    url: 'https://poly.pizza',
  },
  {
    name: 'Mixamo',
    tag: 'Free Auto-Rigger for Any Humanoid',
    desc: 'Have a static AI character mesh? Upload it to Mixamo to auto-rig a full skeleton in 1 minute.',
    how: 'Export as .glb (or convert via Blender/online) and Tilewright auto-maps all Mixamo bones!',
    url: 'https://www.mixamo.com',
  },
  {
    name: 'VRoid Hub',
    tag: 'Anime / Stylized .VRM Avatars',
    desc: 'Free stylized & anime-style 3D avatars with full skeletons and facial expressions.',
    how: 'Download .vrm and drop it straight onto Tilewright 3D — VRM is glTF-compatible!',
    url: 'https://hub.vroid.com',
  },
];

/**
 * Intuitive "Get 3D Models & Put Yourself in the Game" modal.
 * Supports pasting ANY online .glb/.gltf/.vrm URL, drag-and-drop local files,
 * launching AI 3D model / selfie avatar makers, picking upgraded stylized presets,
 * or jumping into Webcam Face Scan ("Put Myself in Game").
 */
export function ModelImporterModal() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'create' | 'import' | 'ai' | 'presets'>('import');
  const [url, setUrl] = useState('');
  const [attachMocap, setAttachMocap] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const models3d = useApp((s) => s.models3d);

  useEffect(() => {
    const onOpen = (): void => {
      setErr('');
      setOpen(true);
    };
    document.addEventListener('tw:open-model-hub', onOpen);
    return () => document.removeEventListener('tw:open-model-hub', onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const handleDownloadUrl = async (): Promise<void> => {
    if (!url.trim()) return;
    setErr('');
    setBusy(true);
    try {
      await store.importModel3DFromUrl(url.trim(), { spawnInScene: true, attachMocap });
      setUrl('');
      setOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleBrowse = async (): Promise<void> => {
    setErr('');
    setBusy(true);
    try {
      const rel = await store.importModel3D();
      if (rel) {
        store.setRenderMode('3d');
        const created = store.add3DNode('gltf', { modelAsset: rel });
        if (created && attachMocap) store.attachMocapToSelection({ source: 'live' });
        setOpen(false);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    setErr('');
    setBusy(true);
    try {
      await store.importDroppedModel3D(file, { spawnInScene: true, attachMocap });
      setOpen(false);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const applyPreset = (label: string, appearance: HumanoidAppearance): void => {
    const doc = store.doc;
    if (!doc) return;
    store.setRenderMode('3d');
    const selId = store.state.selection[0];
    if (selId) {
      doc.updateEntities([selId], `Apply ${label} avatar`, (ent) => {
        ent.components[C3D.Mesh3D] = makeMesh3D({ shape: 'humanoid', humanoid: appearance });
      });
      if (attachMocap) store.attachMocapToSelection({ source: 'live' });
    } else {
      const created = store.add3DNode('humanoid', { name: label, mocap: attachMocap });
      if (created) {
        doc.updateEntities([created.id], `Style ${label}`, (ent) => {
          ent.components[C3D.Mesh3D] = makeMesh3D({ shape: 'humanoid', humanoid: appearance });
        });
      }
    }
    setOpen(false);
  };

  const openExternal = (targetUrl: string): void => {
    if (api().openExternal) {
      void api().openExternal!(targetUrl);
    } else {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <ModalBackdrop testId="model-importer-modal" dismiss={() => setOpen(false)}>
      <div
        role="dialog"
        aria-label="3D Models"
        style={{
          width: 'min(1040px, 95vw)',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--panel)',
          color: 'var(--fg)',
          border: '1px solid var(--line)',
          borderRadius: 12,
          overflow: 'hidden',
          boxShadow: '0 24px 60px rgba(0,0,0,0.55)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
          <div>
            <strong className="tw-btn-icon" style={{ fontSize: 15.5 }}><Icon name="cube" size={16} /> 3D Models &amp; Characters</strong>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>Import 3D assets from disk or URL, or create and customize characters and avatars.</div>
          </div>
          <button className="tw-btn-icon" onClick={() => setOpen(false)}><Icon name="close" size={13} /> Close</button>
        </div>

        <div className="specialist-tabs model-tabs" data-testid="model-importer-tabs">
          <span className="model-tab-group-label">Import</span>
          <button
            data-testid="model-tab-import"
            className={tab === 'import' ? 'selected tw-btn-icon' : 'tw-btn-icon'}
            onClick={() => setTab('import')}
          >
            <Icon name="download" size={13} /> Import 3D File / URL
          </button>
          <span className="model-tab-sep" aria-hidden="true" />
          <span className="model-tab-group-label">Create / Avatar</span>
          <button
            data-testid="model-tab-create"
            className={tab === 'create' ? 'selected tw-btn-icon' : 'tw-btn-icon'}
            onClick={() => setTab('create')}
          >
            <Icon name="cube" size={13} /> Create or optimize 3D
          </button>
          <button
            data-testid="model-tab-presets"
            className={tab === 'presets' ? 'selected tw-btn-icon' : 'tw-btn-icon'}
            onClick={() => setTab('presets')}
          >
            <Icon name="person" size={13} /> Built-in Stylized Avatars
          </button>
          <button
            data-testid="model-tab-ai"
            className={tab === 'ai' ? 'selected tw-btn-icon' : 'tw-btn-icon'}
            onClick={() => setTab('ai')}
          >
            <Icon name="sparkles" size={13} /> AI 3D Model makers
          </button>
        </div>

        <div style={{ padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {err && (
            <div style={{ padding: 10, borderRadius: 6, background: 'var(--panel-2)', border: '1px solid var(--bad)', color: 'var(--bad)', fontSize: 12.5 }}>
              {err}
            </div>
          )}

          {tab === 'create' && (
            <>
              <LocalModels />
              <div className="model-avatar-callout">
                <div>
                  <strong>Need live face &amp; body capture on a character?</strong>
                  <div className="hint" style={{ margin: '2px 0 0' }}>Open the Webcam Mocap Studio to scan your face or record pose clips directly onto a character rig.</div>
                </div>
                <button
                  type="button"
                  className="tw-btn-icon"
                  data-testid="btn-open-mocap-from-hub"
                  onClick={() => {
                    setOpen(false);
                    store.set({ workspace: 'mocap' });
                  }}
                >
                  <Icon name="camera" size={13} /> Open Mocap Studio
                </button>
              </div>
            </>
          )}
          {tab === 'import' && (
            <>
              {/* Local File Drag & Drop / Browse */}
              <div
                data-testid="model-drop-zone"
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => void handleDrop(e)}
                style={{
                  border: `2px dashed ${dragOver ? 'var(--accent)' : 'var(--line)'}`,
                  background: dragOver ? 'var(--panel-2)' : 'var(--bg)',
                  borderRadius: 10,
                  padding: '22px 16px',
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <Icon name="box" size={26} style={{ color: 'var(--accent-text)' }} />
                <strong style={{ fontSize: 13.5 }}>Drop a local 3D file (.glb, .gltf, .vrm, .fbx, .obj, .stl, .ply)</strong>
                <div style={{ fontSize: 12, color: 'var(--muted)', maxWidth: 620 }}>
                  Recommended for characters &amp; materials: self-contained <strong>.glb</strong> or <strong>.vrm</strong> (embedded textures, skeleton &amp; 52 blendshapes). Single-file <strong>.gltf, .fbx, .obj, .stl, .ply</strong> geometry is also imported directly.
                </div>
                <button className="primary tw-btn-icon" disabled={busy} onClick={() => void handleBrowse()}>
                  <Icon name="folder" size={13} /> Browse Computer (.glb, .gltf, .vrm, .fbx, .obj, .stl, .ply)…
                </button>
              </div>

              {/* Online URL Downloader */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 8, background: 'var(--panel-2)', border: '1px solid var(--line)' }}>
                <strong style={{ fontSize: 13 }}>Download from direct https:// URL (.glb, .gltf, .vrm, .fbx, .obj, .stl, .ply · max 64 MB)</strong>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    data-testid="input-model-url"
                    type="url"
                    placeholder="https://models.readyplayer.me/your-avatar.glb  (or direct .glb/.vrm/.fbx/.obj link)"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    style={{ flex: 1 }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleDownloadUrl();
                    }}
                  />
                  <button data-testid="btn-download-model-url" className="primary tw-btn-icon" disabled={busy || !url.trim()} onClick={() => void handleDownloadUrl()}>
                    <Icon name="download" size={13} />
                    <span>{busy ? 'Downloading…' : 'Import URL'}</span>
                  </button>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  Direct file links only (no external textures). Ready Player Me <code>.glb</code> links automatically request ARKit morph targets.
                </div>
                <label className="field check" style={{ margin: 0 }}>
                  <input type="checkbox" checked={attachMocap} onChange={(e) => setAttachMocap(e.target.checked)} />
                  <span>Auto-wire humanoid Mocap rig &amp; face blendshapes on import</span>
                </label>
              </div>

              {/* Project models already imported */}
              {models3d.length > 0 && (
                <div>
                  <strong style={{ fontSize: 12.5, display: 'block', marginBottom: 6 }}>Already in this Project ({models3d.length})</strong>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {models3d.map((rel) => (
                      <button
                        key={rel}
                        className="tw-btn-icon"
                        onClick={() => {
                          store.setRenderMode('3d');
                          const created = store.add3DNode('gltf', { modelAsset: rel });
                          if (created && attachMocap) store.attachMocapToSelection({ source: 'live' });
                          setOpen(false);
                        }}
                      >
                        <Icon name="cube" size={13} /> Place {rel.split('/').pop()}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {tab === 'ai' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {AI_MODEL_MAKERS.map((m) => (
                <div
                  key={m.name}
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    background: 'var(--panel-2)',
                    border: '1px solid var(--line)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <strong style={{ fontSize: 13.5 }}>{m.name}</strong>
                    <span style={{ fontSize: 10.5, padding: '1px 6px', borderRadius: 8, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--accent-text)' }}>
                      {m.tag}
                    </span>
                  </div>
                  <div style={{ fontSize: 12 }}>{m.desc}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{m.how}</div>
                  <div style={{ marginTop: 'auto', paddingTop: 4 }}>
                    <button className="small tw-btn-icon" onClick={() => openExternal(m.url)}>
                      <span>Open {m.name}</span>
                      <Icon name="external" size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'presets' && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                {Object.entries(AVATAR_PRESETS).map(([key, p]) => (
                  <button
                    key={key}
                    onClick={() => applyPreset(p.label, p.appearance)}
                    style={{
                      padding: 12,
                      borderRadius: 8,
                      textAlign: 'left',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      background: 'var(--panel-2)',
                      color: 'var(--fg)',
                      border: '1px solid var(--line)',
                    }}
                  >
                    <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                      {[p.appearance.shirtColor, p.appearance.accentColor, p.appearance.hairColor, p.appearance.skinColor].map((c, i) => (
                        <span
                          key={i}
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: '50%',
                            background: `#${c.toString(16).padStart(6, '0')}`,
                            border: '1px solid var(--line)',
                          }}
                        />
                      ))}
                    </div>
                    <strong style={{ fontSize: 13 }}>{p.label}</strong>
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>Hair: {p.appearance.hairStyle} · Full 52-expression Mocap rig</span>
                  </button>
                ))}
              </div>
              <div className="model-avatar-callout">
                <div>
                  <strong>Put yourself in the game with Webcam Mocap</strong>
                  <div className="hint" style={{ margin: '2px 0 0' }}>Capture your face texture and drive any character with live camera expressions and body tracking.</div>
                </div>
                <button
                  type="button"
                  className="tw-btn-icon"
                  onClick={() => {
                    setOpen(false);
                    store.set({ workspace: 'mocap' });
                  }}
                >
                  <Icon name="camera" size={13} /> Open Mocap Studio
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </ModalBackdrop>
  );
}
