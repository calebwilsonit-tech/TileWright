import { ModalBackdrop } from '../components/ModalBackdrop';
import { useEffect, useState } from 'react';
import type { DockviewApi, IDockviewHeaderActionsProps } from 'dockview-react';
import { Icon } from '../components/Icons';
import { store, type RenderMode } from './store';

export type Layout = ReturnType<DockviewApi['toJSON']>;
export interface NamedLayout { name: string; mode: RenderMode; data: Layout }

interface SavedSizes {
  w: number;
  h: number;
  groups: { id: string; width: number; height: number }[];
}
const preMaximize = new WeakMap<DockviewApi, SavedSizes>();
const restoreRaf = new WeakMap<DockviewApi, number>();

function cancelRestoreRaf(dock: DockviewApi): void {
  const id = restoreRaf.get(dock);
  if (id !== undefined) {
    window.cancelAnimationFrame(id);
    restoreRaf.delete(dock);
  }
}

function restoreGroupSizes(dock: DockviewApi): void {
  const snap = preMaximize.get(dock);
  if (!snap) return;
  preMaximize.delete(dock);
  const sx = snap.w > 0 ? dock.width / snap.w : 1;
  const sy = snap.h > 0 ? dock.height / snap.h : 1;
  const apply = (): void => {
    for (const g of snap.groups) {
      dock.getGroup(g.id)?.api.setSize({ width: Math.round(g.width * sx), height: Math.round(g.height * sy) });
    }
  };
  apply();
  cancelRestoreRaf(dock);
  restoreRaf.set(dock, window.requestAnimationFrame(() => {
    restoreRaf.delete(dock);
    apply();
  }));
}

export function MaximizeTab({ api, containerApi, activePanel }: IDockviewHeaderActionsProps) {
  const [full, setFull] = useState(api.isMaximized());
  useEffect(() => {
    const sub = containerApi.onDidMaximizedGroupChange(() => {
      const max = api.isMaximized();
      setFull(max);
      if (!containerApi.hasMaximizedGroup()) restoreGroupSizes(containerApi);
    });
    return () => {
      sub.dispose();
      cancelRestoreRaf(containerApi);
    };
  }, [api, containerApi]);
  const label = (full ? 'Restore ' : 'Maximize ') + (activePanel?.title ?? 'active tab');
  const toggle = (): void => {
    if (full) {
      api.exitMaximized();
      restoreGroupSizes(containerApi);
    } else {
      if (!containerApi.hasMaximizedGroup()) {
        preMaximize.set(containerApi, {
          w: containerApi.width,
          h: containerApi.height,
          groups: containerApi.groups.map((g) => ({ id: g.id, width: g.api.width, height: g.api.height })),
        });
      }
      api.maximize();
    }
  };
  return (
    <button className="dock-maximize" title={label} aria-label={label} onClick={toggle}>
      <Icon name={full ? 'copy' : 'window'} size={14} />
    </button>
  );
}

export function LayoutDialog({ dock, mode, saved, update, recall, close }: {
  dock: DockviewApi; mode: RenderMode; saved: NamedLayout[]; update(items: NamedLayout[]): void;
  recall(layout: Layout): void; close(): void;
}) {
  const [name, setName] = useState('');
  const items = saved.filter((item) => item.mode === mode);
  const exists = items.some((item) => item.name === name.trim());
  const persist = (next: NamedLayout[]): void => {
    update(next);
    void store.saveSetting('namedLayouts', next);
  };
  return (
    <ModalBackdrop dismiss={close}>
      <div className="dialog" role="dialog" aria-label="Panel layouts" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{mode.toUpperCase()} panel layouts</h2>
        <form className="row" onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || exists) return;
          persist([...saved, { mode, name: name.trim(), data: dock.toJSON() }]);
          setName('');
        }}>
          <input aria-label="Layout name" placeholder="Layout name" maxLength={48} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          <button className="primary" disabled={!name.trim() || exists}>Save layout</button>
        </form>
        {exists && <p role="status">Choose a different name or delete the existing layout.</p>}
        {items.map((item) => (
          <div className="row layout-item" key={item.name}>
            <span className="grow">{item.name}</span>
            <button onClick={() => { recall(item.data); close(); }}>Recall</button>
            <button aria-label={'Delete ' + item.name} onClick={() => persist(saved.filter((s) => s !== item))}>Delete</button>
          </div>
        ))}
        <div className="row end"><button onClick={close}>Close</button></div>
      </div>
    </ModalBackdrop>
  );
}
