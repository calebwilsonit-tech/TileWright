import { useState } from 'react';
import { C3D, makeTransform3D, type EntityData, type Mesh3D, type Transform3D } from '@tilewright/runtime';
import { store, useApp } from '../app/store';
import { Icon, type IconName } from '../components/Icons';

function iconNameFor(e: EntityData): IconName {
  if (e.components.mocapAvatar) return 'person';
  if (e.components[C3D.Sprite3D]) return 'image';
  if (e.components[C3D.Camera3D]) return 'camera';
  if (e.components[C3D.Light3D]) return 'light';
  if (e.components[C3D.Particles3D]) return 'sparkles';
  const m = e.components[C3D.Mesh3D] as Mesh3D | undefined;
  if (m?.shape === 'humanoid') return 'person';
  if (m?.shape === 'spriteRig') return 'wand';
  if (m?.shape === 'gltf') return 'box';
  if (m?.shape === 'sphere') return 'sphere';
  if (m?.shape === 'empty') return 'folder';
  if (m) return 'cube';
  if (e.tags.includes('player')) return 'person';
  return 'cube';
}

interface TreeNode {
  entity: EntityData;
  children: TreeNode[];
}

function buildTree(entities: EntityData[]): TreeNode[] {
  const byId = new Map<string, TreeNode>();
  for (const e of entities) byId.set(e.id, { entity: e, children: [] });
  const roots: TreeNode[] = [];
  for (const e of entities) {
    const node = byId.get(e.id)!;
    const parentId = (e.components[C3D.Transform3D] as Transform3D | undefined)?.parent;
    const parent = parentId && parentId !== e.id ? byId.get(parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

export function SceneTreePanel() {
  useApp((s) => s.docVersion);
  const selection = useApp((s) => s.selection);
  const mode = useApp((s) => s.mode);
  const prefabNames = useApp((s) => s.prefabNames);
  const [query, setQuery] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [prefabOpen, setPrefabOpen] = useState(false);

  const doc = store.doc;
  if (!doc) return <div className="panel-body"><p className="hint">Open a scene to see its 3D Scene Tree.</p></div>;

  const q = query.trim().toLowerCase();
  const filtered = q
    ? doc.entities.filter((e) => e.name.toLowerCase().includes(q) || e.tags.some((t) => t.toLowerCase().includes(q)))
    : doc.entities;
  const roots = buildTree(filtered);
  const selectedId = selection[0];

  const addNode = (kind: Parameters<typeof store.add3DNode>[0]): void => {
    store.setRenderMode('3d');
    store.add3DNode(kind, { parent: selectedId });
    setAddOpen(false);
  };

  const importGltf = async (): Promise<void> => {
    setAddOpen(false);
    const rel = await store.importModel3D();
    if (rel) {
      store.setRenderMode('3d');
      store.add3DNode('gltf', { modelAsset: rel, parent: selectedId });
    }
  };

  const duplicateSelected = (): void => {
    if (!selectedId) return;
    const added = doc.duplicateSubtree(selectedId, 1);
    if (added[0]) store.select([added[0].id]);
  };

  const placePrefab = (prefabName: string): void => {
    store.setRenderMode('3d');
    store.placePrefab3D(prefabName, { parent: selectedId });
    setPrefabOpen(false);
  };

  const saveSelectedAsPrefab = async (): Promise<void> => {
    if (!selectedId) return;
    const orig = doc.getEntity(selectedId);
    if (!orig) return;
    const base = (orig.name || 'Prefab3D').replace(/[^A-Za-z0-9 _-]+/g, '').trim() || 'Prefab3D';
    let candidate = base;
    let n = 2;
    while (prefabNames.includes(candidate)) {
      candidate = `${base} ${n++}`;
    }
    await store.createPrefab(selectedId, candidate);
    setPrefabOpen(false);
  };

  const reparent = (childId: string, newParentId: string): void => {
    doc.updateEntities([childId], 'Reparent 3D node', (e) => {
      const t3 = (e.components[C3D.Transform3D] as Transform3D | undefined) ?? makeTransform3D();
      e.components[C3D.Transform3D] = {
        ...t3,
        parent: newParentId || undefined,
      };
    });
  };

  const renderNode = (node: TreeNode, depth: number) => {
    const e = node.entity;
    const isSel = selection.includes(e.id);
    const mesh = e.components[C3D.Mesh3D] as Mesh3D | undefined;
    const vis = mesh ? mesh.visible !== false : true;
    return (
      <div key={e.id}>
        <div
          className={`scene-tree-row${isSel ? ' selected' : ''}`}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 6px',
            paddingLeft: 8 + depth * 16,
            cursor: 'pointer',
            borderRadius: 4,
            background: isSel ? 'var(--accent)' : 'transparent',
            color: isSel ? 'var(--accent-fg)' : undefined,
            opacity: vis ? 1 : 0.45,
          }}
          onClick={(ev) => {
            if (ev.shiftKey) {
              store.select(isSel ? selection.filter((id) => id !== e.id) : [...selection, e.id]);
            } else {
              store.select([e.id]);
            }
          }}
        >
          <Icon name={iconNameFor(e)} size={14} />
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5 }}>
            {e.name || e.id}
          </span>
          {e.components.mocapAvatar ? (
            <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 8, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--fg)' }}>
              MOCAP
            </span>
          ) : null}
          {mesh && (
            <button
              title={vis ? 'Hide 3D mesh' : 'Show 3D mesh'}
              aria-label={vis ? `Hide ${e.name || e.id}` : `Show ${e.name || e.id}`}
              style={{ padding: '2px 4px', opacity: 0.8, display: 'inline-flex', alignItems: 'center' }}
              onClick={(ev) => {
                ev.stopPropagation();
                doc.updateEntities([e.id], 'Toggle 3D visibility', (ent) => {
                  const m = ent.components[C3D.Mesh3D] as Mesh3D | undefined;
                  if (m) m.visible = !vis;
                });
              }}
            >
              <Icon name={vis ? 'eye' : 'eyeOff'} size={13} />
            </button>
          )}
        </div>
        {node.children.map((ch) => renderNode(ch, depth + 1))}
      </div>
    );
  };

  return (
    <div className="panel-body" data-testid="scene-tree-panel" style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%' }}>
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          data-testid="btn-add-3d-node"
          className="primary"
          disabled={mode === 'play'}
          onClick={() => {
            setAddOpen((v) => !v);
            setPrefabOpen(false);
          }}
          title="Add a new 3D node (child of selected node if one is selected)"
        >
          + 3D Node
        </button>
        <button
          data-testid="btn-add-3d-prefab"
          disabled={mode === 'play'}
          onClick={() => {
            setPrefabOpen((v) => !v);
            setAddOpen(false);
          }}
          title="Place a reusable Prefab (Enemy/Prop) or save selected node (+ children) as a Prefab"
        >
          + Prefab
        </button>
        <button disabled={mode === 'play' || !selectedId} onClick={duplicateSelected} title="Duplicate selected node and all of its child nodes">
          Duplicate
        </button>
        <button
          disabled={mode === 'play' || !selectedId}
          onClick={() => {
            if (selectedId) {
              doc.removeEntities([selectedId], 'Delete node');
              store.select([]);
            }
          }}
          title="Delete selected node"
        >
          Delete
        </button>
      </div>

      {addOpen && (
        <div className="tw-inline-menu">
          <div className="tw-pop-label">Characters &amp; 2D-in-3D</div>
          <button className="tw-pop-item" onClick={() => addNode('humanoid')}><Icon name="person" size={14} /> 3D Mocap Humanoid</button>
          <button className="tw-pop-item" onClick={() => addNode('spriteRig')}><Icon name="wand" size={14} /> 2D Sprite → Rigged 3D</button>
          <button className="tw-pop-item" onClick={() => addNode('sprite3d')}><Icon name="image" size={14} /> 2D Sprite (HD-2D / 2.5D)</button>
          <button className="tw-pop-item" onClick={() => void importGltf()}><Icon name="download" size={14} /> Import 3D Model (.GLB/.FBX/.OBJ/.STL)</button>

          <div className="tw-pop-label" style={{ marginTop: 6 }}>Primitives</div>
          <div className="tw-pop-grid">
            <button onClick={() => addNode('box')}>Box</button>
            <button onClick={() => addNode('sphere')}>Sphere</button>
            <button onClick={() => addNode('cylinder')}>Cylinder</button>
            <button onClick={() => addNode('capsule')}>Capsule</button>
            <button onClick={() => addNode('cone')}>Cone</button>
            <button onClick={() => addNode('plane')}>Plane</button>
            <button onClick={() => addNode('torus')}>Torus</button>
            <button onClick={() => addNode('empty')}>Group</button>
          </div>

          <div className="tw-pop-label" style={{ marginTop: 6 }}>Scene &amp; FX</div>
          <div className="tw-pop-grid">
            <button className="tw-btn-icon" onClick={() => addNode('light')}><Icon name="light" size={13} /> Light</button>
            <button className="tw-btn-icon" onClick={() => addNode('camera')}><Icon name="camera" size={13} /> Camera</button>
            <button className="tw-btn-icon" onClick={() => addNode('particles')}><Icon name="sparkles" size={13} /> Particles</button>
          </div>
        </div>
      )}

      {prefabOpen && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: 8,
            borderRadius: 6,
            background: 'var(--panel-2)',
            color: 'var(--fg)',
            border: '1px solid var(--line)',
          }}
        >
          <button className="primary tw-btn-icon" disabled={!selectedId} onClick={() => void saveSelectedAsPrefab()}>
            <Icon name="save" size={13} /> Save Selected (+ Children) as Prefab
          </button>
          {prefabNames.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--muted)', padding: '4px 2px' }}>
              No prefabs yet — select any enemy/prop and save it as a reusable Prefab!
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 160, overflowY: 'auto' }}>
              {prefabNames.map((name) => (
                <button key={name} className="tw-btn-icon" style={{ textAlign: 'left' }} onClick={() => placePrefab(name)}>
                  <Icon name="puzzle" size={13} /> Place "{name}"
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <input
        type="search"
        placeholder="Filter 3D nodes & tags..."
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        style={{ width: '100%' }}
      />

      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {roots.length === 0 ? (
          <p className="hint">No nodes yet. Click "+ 3D Node" to build your 3D world.</p>
        ) : (
          roots.map((n) => renderNode(n, 0))
        )}
      </div>

      {selectedId && (
        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 6, fontSize: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ color: 'var(--muted)' }}>Parent:</span>
            <select
              style={{ flex: 1 }}
              value={(doc.getEntity(selectedId)?.components[C3D.Transform3D] as Transform3D | undefined)?.parent ?? ''}
              onChange={(e) => reparent(selectedId, e.target.value)}
              disabled={mode === 'play'}
            >
              <option value="">(Scene Root)</option>
              {doc.entities
                .filter((e) => e.id !== selectedId)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name || e.id}
                  </option>
                ))}
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
