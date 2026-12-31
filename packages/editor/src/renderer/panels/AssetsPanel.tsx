import { useState } from 'react';
import { store, useApp } from '../app/store';
import { SpriteThumb } from '../studio/StudioView';
import { studio, useStudio } from '../studio/store';
import { applySprite } from '../studio/apply';
import { Icon } from '../components/Icons';

type AssetFilter = 'all' | 'models' | 'sprites' | 'prefabs' | 'sounds' | 'scripts' | 'mocap';

/** Unified asset browser with thumbnail tiles for models, sprites, prefabs, sounds, scripts and mocap clips. */
export function AssetsPanel() {
  useStudio((s) => s.assetsVersion);
  useApp((s) => s.scriptVersion);
  const renderMode = useApp((s) => s.renderMode);
  const prefabNames = useApp((s) => s.prefabNames);
  const models3d = useApp((s) => s.models3d);
  const mocapClips = useApp((s) => s.mocapClips);
  const names = useStudio((s) => s.names);
  const query = useStudio((s) => s.query);
  const selection = useApp((s) => s.selection);
  const [filter, setFilter] = useState<AssetFilter>('all');
  const [picked, setPicked] = useState<string | null>(null);
  const [tagText, setTagText] = useState('');
  const [activeAssetLabel, setActiveAssetLabel] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const matches = (label: string, extraTags: string[] = []): boolean =>
    !q || label.toLowerCase().includes(q) || extraTags.some((t) => t.toLowerCase().includes(q));

  const shownModels = (filter === 'all' || filter === 'models') && renderMode === '3d'
    ? models3d.filter((m) => matches(m))
    : [];
  const shownSprites = filter === 'all' || filter === 'sprites'
    ? names.filter((n) => matches(n, studio.meta.tags[n] ?? []))
    : [];
  const shownPrefabs = filter === 'all' || filter === 'prefabs'
    ? prefabNames.filter((n) => matches(n))
    : [];
  const shownSounds = filter === 'all' || filter === 'sounds'
    ? studio.sounds.filter((s) => matches(s.name))
    : [];
  const shownScripts = filter === 'all' || filter === 'scripts'
    ? [...store.scripts.keys()].sort((a, b) => a.localeCompare(b)).filter((n) => matches(n))
    : [];
  const shownMocap = (filter === 'all' || filter === 'mocap') && renderMode === '3d'
    ? mocapClips.filter((c) => matches(c))
    : [];

  const data = picked ? studio.assets.get(picked) : undefined;
  const filters: { id: AssetFilter; label: string }[] = [
    { id: 'all', label: 'All' },
    ...(renderMode === '3d' ? [{ id: 'models' as const, label: 'Models' }] : []),
    { id: 'sprites', label: 'Sprites' },
    { id: 'prefabs', label: 'Prefabs' },
    { id: 'sounds', label: 'Sounds' },
    { id: 'scripts', label: 'Scripts' },
    ...(renderMode === '3d' ? [{ id: 'mocap' as const, label: 'Mocap' }] : []),
  ];

  const totalCount =
    shownModels.length + shownSprites.length + shownPrefabs.length + shownSounds.length + shownScripts.length + shownMocap.length;

  return (
    <div className="panel assets asset-browser" data-testid="assets-panel">
      <div className="asset-browser-bar">
        <div className="asset-filter-pills" role="tablist" aria-label="Asset type">
          {filters.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={filter === f.id}
              className={filter === f.id ? 'on' : ''}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <input
          className="search"
          type="search"
          placeholder="Search assets…"
          aria-label="Search assets"
          value={query}
          onChange={(e) => studio.set({ query: e.target.value })}
        />
        <span className="grow" />
        {renderMode === '3d' ? (
          <button
            className="tw-btn-icon"
            onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))}
            title="Import or generate 3D models"
          >
            <Icon name="plus" size={13} />
            <span>Import 3D…</span>
          </button>
        ) : (
          <button
            className="tw-btn-icon"
            data-testid="asset-new-sprite"
            onClick={() => store.set({ workspace: 'sprites' })}
            title="Open the Sprite Studio to draw or import a 2D sprite"
          >
            <Icon name="plus" size={13} />
            <span>New sprite…</span>
          </button>
        )}
        <button className="tw-btn-icon" data-testid="sound-add" onClick={() => void studio.importSoundFile()} title="Import WAV, OGG or MP3 sound file">
          <Icon name="music" size={13} />
          <span>Add sound…</span>
        </button>
      </div>

      <div
        className="asset-tiles"
        data-testid="asset-tiles"
        onFocusCapture={(e) => {
          const tile = (e.target as HTMLElement).closest<HTMLElement>('.asset-tile');
          const lbl = tile?.getAttribute('data-full-label') ?? tile?.querySelector('.asset-tile-label')?.textContent?.trim() ?? null;
          if (lbl) setActiveAssetLabel(lbl);
        }}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setActiveAssetLabel(null);
        }}
        onMouseOver={(e) => {
          const tile = (e.target as HTMLElement).closest<HTMLElement>('.asset-tile');
          const lbl = tile?.getAttribute('data-full-label') ?? tile?.querySelector('.asset-tile-label')?.textContent?.trim() ?? null;
          if (lbl) setActiveAssetLabel(lbl);
        }}
        onMouseLeave={() => setActiveAssetLabel(null)}
      >
        {/* Quick category / folder actions when viewing All in a fresh project */}
        {filter === 'all' && renderMode === '3d' && shownModels.length === 0 && !q && (
          <button
            className="asset-tile"
            onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))}
            title="Import or generate 3D models"
          >
            <span className="asset-tile-box">
              <Icon name="folder" size={28} />
            </span>
            <span className="asset-tile-label">Models</span>
          </button>
        )}

        {/* 3D Models */}
        {shownModels.map((rel) => {
          const base = rel.split('/').pop() ?? rel;
          return (
            <button
              key={`model:${rel}`}
              className="asset-tile"
              data-testid={`asset-model-${base}`}
              title={`Place ${rel} in scene`}
              onClick={() => {
                store.setRenderMode('3d');
                store.add3DNode('gltf', { modelAsset: rel });
              }}
            >
              <span className="asset-tile-box">
                <Icon name="cube" size={28} />
              </span>
              <span className="asset-tile-label">{base}</span>
            </button>
          );
        })}

        {/* Sprites with live rendered thumbnails */}
        {shownSprites.map((n) => (
          <button
            key={`sprite:${n}`}
            data-testid={`asset-${n}`}
            className={`asset-tile${picked === n ? ' on' : ''}`}
            title={n}
            onClick={() => {
              setPicked(n);
              setTagText((studio.meta.tags[n] ?? []).join(', '));
            }}
            onDoubleClick={() => {
              store.set({ workspace: 'sprites' });
              studio.openSprite(n);
            }}
          >
            <span className="asset-tile-box">
              <SpriteThumb data={studio.assets.get(n)!} size={64} />
            </span>
            <span className="asset-tile-label">{n}</span>
          </button>
        ))}

        {/* Prefabs */}
        <div className="prefab-list" data-testid="prefab-list" style={{ display: 'contents' }}>
          {shownPrefabs.map((n) => (
            <div key={`prefab:${n}`} className="asset-tile" title={`Prefab: ${n}`}>
              <span className="asset-tile-box">
                <Icon name="box" size={28} />
              </span>
              <span className="asset-tile-label">{n}</span>
              <div className="asset-tile-actions">
                <button
                  data-testid={`prefab-place-${n}`}
                  onClick={() => {
                    if (renderMode === '3d') {
                      store.placePrefab3D(n);
                    } else {
                      store.setOptions({ prefab: `prefab:${n}` });
                      store.set({ tool: 'place' });
                    }
                  }}
                  title="Place this prefab"
                >
                  Place
                </button>
                <button aria-label={`Delete prefab ${n}`} onClick={() => void store.removePrefab(n)}>
                  <Icon name="close" size={11} />
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Sounds */}
        <div className="sound-list" data-testid="sound-list" style={{ display: 'contents' }}>
          {shownSounds.map((s) => (
            <div key={`sound:${s.file}`} className="asset-tile" data-testid={`sound-${s.name}`} title={s.file}>
              <span className="asset-tile-box">
                <Icon name="music" size={28} />
              </span>
              <span className="asset-tile-label">{s.name}</span>
              <div className="asset-tile-actions">
                <button aria-label={`Play ${s.name}`} title="Listen to sound" onClick={() => void studio.previewSound(s)}>
                  <Icon name="play" size={11} />
                </button>
                <button aria-label={`Delete sound ${s.name}`} onClick={() => void studio.removeSound(s.file)}>
                  <Icon name="close" size={11} />
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Scripts */}
        {shownScripts.map((n) => (
          <button
            key={`script:${n}`}
            className="asset-tile"
            data-testid={`asset-script-${n}`}
            title={`Edit script ${n}`}
            onClick={() => store.set({ workspace: 'code', openScript: n })}
          >
            <span className="asset-tile-box">
              <Icon name="code" size={28} />
            </span>
            <span className="asset-tile-label">{n}</span>
          </button>
        ))}

        {/* Mocap clips */}
        {shownMocap.map((c) => (
          <button
            key={`mocap:${c}`}
            className="asset-tile"
            title={`Mocap clip ${c}`}
            onClick={() => store.set({ workspace: 'mocap' })}
          >
            <span className="asset-tile-box">
              <Icon name="film" size={28} />
            </span>
            <span className="asset-tile-label">{c}</span>
          </button>
        ))}

        {/* Folder shortcuts when browsing empty categories */}
        {filter === 'all' && shownSounds.length === 0 && !q && (
          <button className="asset-tile" onClick={() => void studio.importSoundFile()} title="Import sounds and music">
            <span className="asset-tile-box">
              <Icon name="folder" size={28} />
            </span>
            <span className="asset-tile-label">Sounds</span>
          </button>
        )}
        {filter === 'all' && shownScripts.length === 0 && !q && (
          <button className="asset-tile" onClick={() => store.set({ workspace: 'code' })} title="Open Scripts in Code workspace">
            <span className="asset-tile-box">
              <Icon name="folder" size={28} />
            </span>
            <span className="asset-tile-label">Scripts</span>
          </button>
        )}
        {filter !== 'all' && totalCount === 0 && (
          <p className="hint" style={{ margin: 4 }}>
            No {filter} in this project yet.
          </p>
        )}
      </div>

      <div className="asset-readout" data-testid="asset-readout" aria-live="polite">
        {activeAssetLabel}
      </div>

      {data && (
        <div className="asset-detail" style={{ borderTop: '1px solid var(--line)', paddingTop: 6, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong>{data.name}</strong>
          <span className="muted" style={{ fontSize: 12 }}>
            {data.width} × {data.height} px · {data.frames.length} frame{data.frames.length === 1 ? '' : 's'}
          </span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
            <span className="muted">Tags</span>
            <input
              value={tagText}
              placeholder="character, enemy…"
              onChange={(e) => setTagText(e.target.value)}
              onBlur={() => void studio.setTags(data.name, tagText.split(','))}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </label>
          <button
            onClick={() => {
              store.set({ workspace: 'sprites' });
              studio.openSprite(data.name);
            }}
          >
            Edit in Sprite studio
          </button>
          <button
            data-testid="asset-use"
            disabled={selection.length === 0}
            title={selection.length === 0 ? 'Select an object in the world first' : 'Draw the selected object with this sprite'}
            onClick={() => store.doc?.updateEntities(selection, 'Use sprite', (x) => applySprite(x, data))}
          >
            Use on selected object
          </button>
        </div>
      )}
    </div>
  );
}
