import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { DockviewReact, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { api } from '../project/api';
import { useApp, store, type RenderMode } from './store';
import { COMMANDS, viewportRef } from './commands';
import { CommandPalette, NewSceneDialog, RecoveryDialog, ShortcutsDialog, StatusBar, Toasts, useKeyDispatcher, useShortcuts } from './Chrome';
import { LayoutDialog, MaximizeTab, type Layout, type NamedLayout } from './Layouts';
import { MenuBar } from './MenuBar';
import { Icon } from '../components/Icons';
import { ViewportPanel } from '../panels/ViewportPanel';
import { SceneTreePanel } from '../panels/SceneTreePanel';
import { MocapStudioView } from '../mocap/MocapStudioView';
import { Animator3DView } from '../mocap/Animator3DView';
import { ModelImporterModal } from '../panels/ModelImporterModal';
import { ToolsPanel } from '../panels/ToolsPanel';
import { TilesPanel } from '../panels/TilesPanel';
import { InspectorPanel } from '../panels/InspectorPanel';
import { LayersPanel } from '../panels/LayersPanel';
import { ConsolePanel, HistoryPanel, ProblemsPanel, TracePanel } from '../panels/BottomPanels';
import { StudioView } from '../studio/StudioView';
import { AssetsPanel } from '../panels/AssetsPanel';
import { EventsPanel } from '../panels/EventsPanel';
import { GraphPanel } from '../panels/GraphPanel';
import { StructuresPanel } from '../panels/StructuresPanel';
import { LibraryPanel } from '../panels/LibraryPanel';
import { HubPanel } from '../panels/HubPanel';
import { UiDesigner } from '../uidesigner/UiDesigner';
import { StoryPanel } from '../panels/StoryPanel';
import { DataPanel } from '../panels/DataPanel';
import { GeneratePanel } from '../panels/GeneratePanel';
import { PlaybotPanel } from '../panels/PlaybotPanel';
import { MixerPanel } from '../panels/MixerPanel';
import { ConnectDialog } from './ConnectDialog';
import { ExportDialog } from '../export/ExportDialog';
import { TutorialCard } from '../tutorial/TutorialCard';
import { AssistantPanel } from '../assistant/AssistantPanel';
import { assistant, useAssistant } from '../assistant/store';
import { PluginPanelView, syncPluginPanels } from '../plugins/PluginPanel';

const components: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  viewport: () => <ViewportPanel />,
  sceneTree: () => <SceneTreePanel />,
  tools: () => <ToolsPanel />,
  tiles: () => <TilesPanel />,
  assets: () => <AssetsPanel />,
  inspector: () => <InspectorPanel />,
  layers: () => <LayersPanel />,
  history: () => <HistoryPanel />,
  events: () => <EventsPanel />,
  graphs: () => <GraphPanel />,
  structures: () => <StructuresPanel />,
  library: () => <LibraryPanel />,
  hub: () => <HubPanel />,
  story: () => <StoryPanel />,
  data: () => <DataPanel />,
  generate: () => <GeneratePanel />,
  playbot: () => <PlaybotPanel />,
  mixer: () => <MixerPanel />,
  assistant: AssistantDockPanel,
  problems: () => <ProblemsPanel />,
  console: () => <ConsolePanel />,
  trace: () => <TracePanel />,
  plugin: (props) => <PluginPanelView panelId={String((props.params as { panelId?: string }).panelId ?? '')} />,
};

function AssistantDockPanel() {
  const canStoreKey = useAssistant((s) => s.status?.canStoreKey);
  return (
    <>
      {canStoreKey === false && <p className="hint" role="status">API key storage requires a system keyring. Set up and unlock your keyring, then restart Tilewright.</p>}
      <AssistantPanel />
    </>
  );
}

const CodeView = lazy(() => import('../code/CodeView'));

const LAYOUT_VERSION = 16;

/**
 * Every panel of the world workspace and where it docks when opened.
 * Core panels (Scene/Tools, Viewport, Inspector, Assets, Console, Problems) open by default.
 * Authoring tools (Events, Graph, Story, Data, Mixer, Playbot, etc.) open as full-size tabs over the Viewport.
 */
export const PANELS: { id: string; title: string; ref?: string[]; dir?: 'left' | 'right' | 'below' | 'within'; size?: number }[] = [
  { id: 'viewport', title: 'Viewport' },
  { id: 'sceneTree', title: '3D Scene Tree', ref: ['tools', 'viewport'], dir: 'left', size: 224 },
  { id: 'tools', title: 'Tools', ref: ['sceneTree', 'viewport'], dir: 'left', size: 224 },
  { id: 'tiles', title: 'Tiles', ref: ['tools', 'sceneTree'], dir: 'below', size: 210 },
  { id: 'inspector', title: 'Inspector', ref: ['viewport'], dir: 'right', size: 280 },
  { id: 'layers', title: 'Layers', ref: ['inspector', 'history', 'assistant'], dir: 'within' },
  { id: 'history', title: 'History', ref: ['inspector', 'layers', 'assistant'], dir: 'within' },
  { id: 'assistant', title: 'Claude', ref: ['inspector', 'layers', 'history'], dir: 'within' },
  { id: 'assets', title: 'Assets', ref: ['viewport'], dir: 'below', size: 176 },
  { id: 'console', title: 'Console', ref: ['assets', 'problems'], dir: 'within' },
  { id: 'problems', title: 'Problems', ref: ['assets', 'console'], dir: 'within' },
  // Full-size tool tabs opened over the viewport from the Tools menu
  { id: 'events', title: 'Events', ref: ['viewport'], dir: 'within' },
  { id: 'graphs', title: 'Graph', ref: ['viewport'], dir: 'within' },
  { id: 'story', title: 'Story', ref: ['viewport'], dir: 'within' },
  { id: 'data', title: 'Data', ref: ['viewport'], dir: 'within' },
  { id: 'mixer', title: 'Mixer', ref: ['viewport'], dir: 'within' },
  { id: 'playbot', title: 'Playbot', ref: ['viewport'], dir: 'within' },
  { id: 'trace', title: 'What fired', ref: ['viewport'], dir: 'within' },
  { id: 'structures', title: 'Structures', ref: ['viewport'], dir: 'within' },
  { id: 'library', title: 'Library', ref: ['viewport'], dir: 'within' },
  { id: 'hub', title: 'Hub', ref: ['viewport'], dir: 'within' },
  { id: 'generate', title: 'Generate', ref: ['viewport'], dir: 'within' },
];

const DEFAULT_PANELS_3D = ['viewport', 'sceneTree', 'inspector', 'assets', 'console', 'problems'];
const DEFAULT_PANELS_2D = ['viewport', 'tools', 'tiles', 'inspector', 'assets', 'console', 'problems'];

const LEFT_DOCK_MIN_WIDTH = 148;
const INSPECTOR_MIN_WIDTH = 192;
const LEFT_SIDE_DOCK_IDS = new Set(['sceneTree', 'tools', 'tiles']);
const RIGHT_SIDE_DOCK_IDS = new Set(['inspector', 'layers', 'history', 'assistant']);
const SIDE_DOCK_PANEL_IDS = new Set([...LEFT_SIDE_DOCK_IDS, ...RIGHT_SIDE_DOCK_IDS]);
type SideDockCollapseMode = 'none' | 'inspector' | 'both';
const AUTO_COLLAPSE_MODE: Record<string, SideDockCollapseMode> = {
  mixer: 'both',
  story: 'both',
  graphs: 'inspector',
};

function applyDockConstraints(api: DockviewApi): void {
  const h = api.height || window.innerHeight;
  for (const id of ['sceneTree', 'tools', 'tiles']) {
    api.getPanel(id)?.group.api.setConstraints({ minimumWidth: LEFT_DOCK_MIN_WIDTH });
  }
  api.getPanel('tiles')?.group.api.setConstraints({
    minimumWidth: LEFT_DOCK_MIN_WIDTH,
    minimumHeight: Math.min(200, Math.max(150, Math.round(h * 0.38))),
  });
  api.getPanel('inspector')?.group.api.setConstraints({ minimumWidth: INSPECTOR_MIN_WIDTH });
}

/**
 * Protect usable working space at compact sizes (960x600, 1280x720 @ 125%, 1920x1080 @ 125%)
 * without disturbing intentional user-dragged widths when the viewport still has room.
 */
function enforceCompactDockProportions(api: DockviewApi): void {
  if (api.hasMaximizedGroup()) return;
  const w = api.width || window.innerWidth;
  const h = api.height || window.innerHeight;
  if (w < 300 || h < 200) return;
  applyDockConstraints(api);

  const vp = api.getPanel('viewport');
  const vpGroup = vp?.group;
  const assets = api.getPanel('assets');
  const tiles = api.getPanel('tiles');

  // Keep 2D Tiles tall enough to show search + tile swatches (never crushed to ~109px)
  if (tiles && tiles.group.api.isVisible) {
    const minTilesH = Math.min(210, Math.max(165, Math.round(h * 0.42)));
    if (tiles.group.api.height < minTilesH) {
      tiles.group.api.setSize({ height: minTilesH });
    }
  }

  // Keep drawable viewport height >= 60% of dock height above bottom Assets/Console dock
  if (vpGroup && assets && assets.group !== vpGroup && assets.group.api.isVisible) {
    const maxAssetsH = Math.max(122, Math.min(200, Math.round(h * 0.27)));
    if (vpGroup.api.height < Math.round(h * 0.6) && assets.group.api.height > maxAssetsH) {
      assets.group.api.setSize({ height: maxAssetsH });
    }
  }

  // If a restored layout squeezes the central viewport below 50% width at compact viewports, rebalance gently
  if (vpGroup && vpGroup.api.width < Math.round(w * 0.5)) {
    const left = api.getPanel('sceneTree') ?? api.getPanel('tools');
    const insp = api.getPanel('inspector');
    if (left && left.group !== vpGroup && left.group.api.isVisible) {
      left.group.api.setSize({ width: Math.max(LEFT_DOCK_MIN_WIDTH, Math.min(210, Math.round(w * 0.16))) });
    }
    if (insp && insp.group !== vpGroup && insp.group.api.isVisible) {
      insp.group.api.setSize({ width: Math.max(INSPECTOR_MIN_WIDTH, Math.min(260, Math.round(w * 0.21))) });
    }
  }
}

function applySideDockVisibility(
  api: DockviewApi,
  mode: SideDockCollapseMode,
  stashed: Map<string, { id: string; width: number; height: number }>,
): void {
  const vpGroup = api.getPanel('viewport')?.group;
  const hideLeft = mode === 'both';
  const hideRight = mode === 'both' || mode === 'inspector';
  const shouldHide = (id: string): boolean =>
    (hideLeft && LEFT_SIDE_DOCK_IDS.has(id)) || (hideRight && RIGHT_SIDE_DOCK_IDS.has(id));

  // Remember which center panel is currently active so restoring side docks never steals focus from Story/Graph/Viewport.
  const activeCenter = vpGroup?.activePanel;

  // 1. Restore any stashed panels that should now be visible
  const toRestore = [...stashed.values()].filter((entry) => !shouldHide(entry.id));
  for (const entry of toRestore) {
    stashed.delete(entry.id);
    if (!api.getPanel(entry.id)) {
      placePanel(api, entry.id);
    }
  }
  for (const entry of toRestore) {
    const p = api.getPanel(entry.id);
    if (p && p.group !== vpGroup) {
      if (entry.width >= LEFT_DOCK_MIN_WIDTH) p.group.api.setSize({ width: entry.width });
      if (entry.id === 'tiles' && entry.height >= 120) p.group.api.setSize({ height: entry.height });
    }
  }

  // 2. Stash and remove any currently open side panels that should be hidden
  const toHide = api.panels.filter((p) => p.group !== vpGroup && shouldHide(p.id));
  // Removing the right column can redistribute the entire width evenly. Keep the left column
  // at its current size so the freed space goes to the center workspace.
  const leftWidths = new Map(api.panels
    .filter((p) => mode === 'inspector' && p.group !== vpGroup && LEFT_SIDE_DOCK_IDS.has(p.id))
    .map((p) => [p.group, p.group.api.width]));
  for (const p of toHide) {
    if (!stashed.has(p.id)) {
      stashed.set(p.id, { id: p.id, width: p.group.api.width, height: p.group.api.height });
    }
  }
  for (const p of toHide) {
    const live = api.getPanel(p.id);
    if (live) api.removePanel(live);
  }
  for (const [group, width] of leftWidths) {
    if (width >= LEFT_DOCK_MIN_WIDTH && group.api.width !== width) group.api.setSize({ width });
  }

  if (mode === 'none') {
    enforceCompactDockProportions(api);
  }
  activeCenter?.api.setActive();
}

/** Put a panel in its usual place (next to the first of its neighbours that is open; beside the viewport if none is). */
function placePanel(api: DockviewApi, id: string): void {
  const spec = PANELS.find((p) => p.id === id);
  if (!spec || api.getPanel(id)) return;
  const ref = spec.ref?.find((r) => api.getPanel(r));
  const fallback = api.getPanel('viewport') ? 'viewport' : api.panels[0]?.id;
  // If `tools` and `sceneTree` are both opened, share one left group instead of splitting a second left column
  const dir = (id === 'tools' && ref === 'sceneTree') || (id === 'sceneTree' && ref === 'tools') ? 'within' : (spec.dir ?? 'within');
  const title = id === 'sceneTree' && store.state.renderMode === '2d' ? 'Scene Tree' : spec.title;
  const position = ref
    ? { referencePanel: ref, direction: dir }
    : fallback
      ? { referencePanel: fallback, direction: spec.dir && spec.dir !== 'within' ? spec.dir : ('right' as const) }
      : undefined;
  api.addPanel({
    id,
    component: id,
    title,
    ...(id === 'viewport' ? { renderer: 'always' as const } : {}),
    ...(position ? { position } : {}),
    ...(spec.size && (dir === 'left' || dir === 'right') ? { initialWidth: spec.size } : {}),
    ...(spec.size && dir === 'below' ? { initialHeight: spec.size } : {}),
  });
  if (id === 'sceneTree' || id === 'tools' || id === 'tiles') {
    api.getPanel(id)?.group.api.setConstraints({ minimumWidth: LEFT_DOCK_MIN_WIDTH });
  } else if (id === 'inspector') {
    api.getPanel(id)?.group.api.setConstraints({ minimumWidth: INSPECTOR_MIN_WIDTH });
  }
}

const defaultSizeRaf = new WeakMap<DockviewApi, number>();

function cancelDefaultSizeRaf(api: DockviewApi | null): void {
  if (!api) return;
  const id = defaultSizeRaf.get(api);
  if (id !== undefined) {
    window.cancelAnimationFrame(id);
    defaultSizeRaf.delete(api);
  }
}

function buildDefault(api: DockviewApi, renderMode: RenderMode = store.state.renderMode): void {
  const ids = renderMode === '2d' ? DEFAULT_PANELS_2D : DEFAULT_PANELS_3D;
  for (const id of ids) placePanel(api, id);
  const leftId = renderMode === '2d' ? 'tools' : 'sceneTree';
  const applySizes = (): void => {
    const w = api.width || window.innerWidth;
    const h = api.height || window.innerHeight;
    applyDockConstraints(api);
    api.getPanel(leftId)?.group.api.setSize({ width: Math.max(LEFT_DOCK_MIN_WIDTH, Math.min(220, Math.round(w * 0.16))) });
    api.getPanel('inspector')?.group.api.setSize({ width: Math.min(280, Math.round(w * 0.2)) });
    api.getPanel('assets')?.group.api.setSize({ height: Math.max(122, Math.min(180, Math.round(h * 0.22))) });
    if (renderMode === '2d') {
      api.getPanel('tiles')?.group.api.setSize({ height: Math.min(220, Math.max(175, Math.round(h * 0.44))) });
    }
    enforceCompactDockProportions(api);
  };
  applySizes();
  cancelDefaultSizeRaf(api);
  defaultSizeRaf.set(api, window.requestAnimationFrame(() => {
    defaultSizeRaf.delete(api);
    if (dockApi === api) applySizes();
  }));
  api.getPanel(leftId)?.api.setActive();
  api.getPanel('inspector')?.api.setActive();
  api.getPanel('assets')?.api.setActive();
  api.getPanel('viewport')?.api.setActive();
}

/** Insert the new tab before removing the old one. Losing the entire left
 * group makes Dockview redistribute its width across the remaining groups. */
function swapModePanels(api: DockviewApi, mode: RenderMode): void {
  const next = mode === '3d' ? 'sceneTree' : 'tools';
  const old = mode === '3d' ? 'tools' : 'sceneTree';
  if (!api.getPanel(next) && api.getPanel(old)) {
    api.addPanel({ id: next, component: next, title: PANELS.find((p) => p.id === next)!.title,
      position: { referencePanel: old, direction: 'within' } });
  }
  for (const id of mode === '3d' ? [old, 'tiles'] : [old]) {
    const panel = api.getPanel(id);
    if (panel) api.removePanel(panel);
  }
  placePanel(api, next);
  if (mode === '2d') placePanel(api, 'tiles');
  enforceCompactDockProportions(api);
  cancelDefaultSizeRaf(api);
  defaultSizeRaf.set(api, window.requestAnimationFrame(() => {
    defaultSizeRaf.delete(api);
    if (dockApi === api) enforceCompactDockProportions(api);
  }));
  api.getPanel(next)?.api.setActive();
}

function restoreDock(dock: DockviewApi, layout?: Layout): void {
  if (layout?.panels?.viewport) {
    try {
      dock.fromJSON(layout, { reuseExistingPanels: true });
      if (dock.getPanel('viewport')) {
        enforceCompactDockProportions(dock);
        cancelDefaultSizeRaf(dock);
        defaultSizeRaf.set(dock, window.requestAnimationFrame(() => {
          defaultSizeRaf.delete(dock);
          if (dockApi === dock) enforceCompactDockProportions(dock);
        }));
        return;
      }
    } catch { /* Discard an incompatible saved layout. */ }
  }
  dock.clear();
  buildDefault(dock);
}

/** The open layout, for the Panels menu (the dock is made once per window). */
let dockApi: DockviewApi | null = null;

/** The Panels menu: core docked workspace panels + layout management (specialist studios live in the top Tools menu). */
function PanelsMenu() {
  const renderMode = useApp((s) => s.renderMode);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('[data-panels-menu]')) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        trigger.current?.focus();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const shown = new Set(dockApi?.panels.map((p) => p.id) ?? []);
  const coreIds = renderMode === '3d'
    ? ['viewport', 'sceneTree', 'inspector', 'assets', 'console', 'problems']
    : ['viewport', 'tools', 'tiles', 'inspector', 'assets', 'console', 'problems'];
  const utilityIds = ['layers', 'history', 'assistant'];
  const byId = (id: string) => PANELS.find((p) => p.id === id)!;
  const renderPanelItem = (id: string) => {
    const p = byId(id);
    return (
      <button key={p.id} role="menuitemcheckbox" aria-checked={shown.has(p.id)} data-testid={`panels-${p.id}`} style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => (document.dispatchEvent(new CustomEvent('tw:show-panel', { detail: p.id })), setOpen(false))}>
        {shown.has(p.id) ? '✓ ' : '\u2003'}
        {p.title}
      </button>
    );
  };
  return (
    <span className="panels-menu" data-panels-menu style={{ position: 'relative' }}>
      <button ref={trigger} className="statusbar-btn" data-testid="btn-panels" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title="Show or restore docked workspace panels and saved layouts">
        Panels
      </button>
      {open && (
        <div role="menu" className="menu panels-popover" data-testid="panels-menu" style={{ position: 'absolute', right: 0, bottom: '100%', zIndex: 50, minWidth: 196, maxHeight: '70vh', overflowY: 'auto', background: 'var(--panel)', border: '1px solid var(--line)', padding: 4 }}>
          <div className="menubar-label">Workspace panels</div>
          {coreIds.map(renderPanelItem)}
          <div className="menubar-sep" role="separator" />
          <div className="menubar-label">Dock utilities</div>
          {utilityIds.map(renderPanelItem)}
          <div className="menubar-sep" role="separator" />
          <div className="menubar-label">Layouts</div>
          <button role="menuitem" style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => {
            trigger.current?.focus();
            setOpen(false);
            document.dispatchEvent(new CustomEvent('tw:layouts'));
          }}>Named layouts…</button>
          <button role="menuitem" data-testid="panels-reset" style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => (document.dispatchEvent(new CustomEvent('tw:reset-layout')), setOpen(false))}>
            Reset layout
          </button>
        </div>
      )}
    </span>
  );
}

function Toolbar({
  saved,
  onRecallLayout,
  sideDocksCollapsed,
  onToggleSideDocks,
}: {
  saved: NamedLayout[];
  onRecallLayout: (layout: Layout) => void;
  sideDocksCollapsed: boolean;
  onToggleSideDocks: () => void;
}) {
  const mode = useApp((s) => s.mode);
  const paused = useApp((s) => s.paused);
  const hotReload = useApp((s) => s.hotReload);
  const ws = useApp((s) => s.workspace);
  const renderMode = useApp((s) => s.renderMode);
  const run = (id: string) => () => COMMANDS.find((c) => c.id === id)?.run();
  const [layoutsOpen, setLayoutsOpen] = useState(false);
  const layoutsTrigger = useRef<HTMLButtonElement>(null);
  const modeSaved = saved.filter((item) => item.mode === renderMode);

  useEffect(() => {
    if (!layoutsOpen) return;
    const onDown = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('[data-toolbar-layouts]')) setLayoutsOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLayoutsOpen(false);
        layoutsTrigger.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [layoutsOpen]);

  return (
    <header className="toolbar slim" data-testid="toolbar">
      <nav className="tw-seg" aria-label="Editors">
        <button data-testid="btn-ws-world" className={ws === 'world' ? 'on' : ''} aria-pressed={ws === 'world'} onClick={() => store.set({ workspace: 'world' })} title="Build the world (Ctrl+1)" disabled={mode === 'play'}>
          World
        </button>
        {renderMode === '3d' ? (
          <>
            <button data-testid="btn-ws-mocap" className={ws === 'mocap' ? 'on' : ''} aria-pressed={ws === 'mocap'} onClick={() => store.set({ workspace: 'mocap' })} title="Record and live-stream AI Face & Body Motion Capture">
              Characters
            </button>
            <button data-testid="btn-ws-anim3d" className={ws === 'anim3d' ? 'on' : ''} aria-pressed={ws === 'anim3d'} onClick={() => store.set({ workspace: 'anim3d' })} title="Create 3D keyframe animations">
              Animate
            </button>
          </>
        ) : (
          <button data-testid="btn-ws-sprites" className={ws === 'sprites' ? 'on' : ''} aria-pressed={ws === 'sprites'} onClick={() => store.set({ workspace: 'sprites' })} title="Draw and animate sprites (Ctrl+2)" disabled={mode === 'play'}>
            Sprites
          </button>
        )}
        <button data-testid="btn-ws-ui" className={ws === 'ui' ? 'on' : ''} aria-pressed={ws === 'ui'} onClick={() => store.set({ workspace: 'ui' })} title="Design screens, menus and HUD (Ctrl+4)" disabled={mode === 'play'}>
          UI
        </button>
        <button data-testid="btn-ws-code" className={ws === 'code' ? 'on' : ''} aria-pressed={ws === 'code'} onClick={() => store.set({ workspace: 'code' })} title="Write scripts in code (Ctrl+3)">
          Code
        </button>
      </nav>

      <span className="grow" />

      {(ws === 'world' || ws === 'code' || ws === 'ui') && (
        <div className="toolbar-transport">
          {mode === 'edit' ? (
            <>
              <button
                data-testid="btn-play"
                className="play tw-btn-icon"
                onClick={(e) => {
                  e.currentTarget.blur();
                  if (ws !== 'world') store.set({ workspace: 'world' });
                  store.play();
                }}
                title="Play the scene in the editor (F5)"
              >
                <Icon name="play" size={13} />
                <span>Play</span>
              </button>
              <button disabled title="Pause while playing (F6)">
                Pause
              </button>
              <button disabled title="Stop playing (Shift+F5 or Esc)">
                Stop
              </button>
            </>
          ) : (
            <>
              <button data-testid="btn-pause" className="tw-btn-icon" onClick={(e) => (e.currentTarget.blur(), store.togglePause())} aria-pressed={paused} title="Pause or resume (F6)">
                <Icon name={paused ? 'play' : 'pause'} size={13} />
                <span>{paused ? 'Resume' : 'Pause'}</span>
              </button>
              <button data-testid="btn-step" className="tw-btn-icon" onClick={() => store.step()} title="Advance one frame (F10)">
                <Icon name="step" size={13} />
                <span className="toolbar-hide-sm">Step</span>
              </button>
              <button data-testid="btn-hot-reload" className="tw-btn-icon" onClick={() => store.requestHotReload()} title="Apply edits to running game (F7)">
                <Icon name="reload" size={13} />
                <span className="toolbar-hide-sm">Apply edits</span>
              </button>
              <label className="field check inline toolbar-hide-sm" title="Reload the game after every edit while running" style={{ margin: 0, fontSize: 12 }}>
                <input data-testid="chk-hot-reload" type="checkbox" checked={hotReload} onChange={(e) => store.setHotReload(e.target.checked)} />
                <span>As I edit</span>
              </label>
              <button data-testid="btn-stop" className="stop tw-btn-icon" onClick={() => store.stop()} title="Stop and return to editing (Shift+F5 or Esc)">
                <Icon name="stop" size={12} />
                <span>Stop</span>
              </button>
            </>
          )}
        </div>
      )}

      <span className="grow" />

      <div className="toolbar-right">
        {ws === 'world' && mode === 'edit' && (
          <>
            <button
              data-testid="btn-toggle-side-docks"
              className={sideDocksCollapsed ? 'primary tw-btn-icon' : 'tw-btn-icon'}
              aria-pressed={sideDocksCollapsed}
              onClick={onToggleSideDocks}
              title={
                sideDocksCollapsed
                  ? (renderMode === '2d' ? 'Show Tools, Tiles and Inspector side docks' : 'Show Scene Tree and Inspector side docks')
                  : (renderMode === '2d' ? 'Collapse Tools, Tiles and Inspector side docks for more workspace' : 'Collapse unrelated Scene Tree and Inspector side docks for more workspace')
              }
            >
              <Icon name="window" size={13} />
              <span className="toolbar-hide-sm">{sideDocksCollapsed ? 'Show docks' : 'Focus'}</span>
            </button>
            <span className="toolbar-layouts-anchor" data-toolbar-layouts style={{ position: 'relative' }}>
              <button
                ref={layoutsTrigger}
                data-testid="btn-toolbar-layouts"
                className={layoutsOpen ? 'primary tw-btn-icon' : 'tw-btn-icon'}
                aria-haspopup="menu"
                aria-expanded={layoutsOpen}
                onClick={() => setLayoutsOpen((v) => !v)}
                title="Save or recall named panel layouts"
              >
                <Icon name="layers" size={13} />
                <span className="toolbar-hide-sm">Layouts ▾</span>
              </button>
              {layoutsOpen && (
                <div role="menu" className="menubar-dropdown toolbar-layouts-menu" data-testid="toolbar-layouts-menu">
                  <div className="menubar-label">{renderMode.toUpperCase()} Layouts</div>
                  {modeSaved.length === 0 ? (
                    <div className="hint" style={{ padding: '4px 9px', fontSize: 12 }}>No saved layouts yet.</div>
                  ) : (
                    modeSaved.map((item) => (
                      <button
                        key={item.name}
                        role="menuitem"
                        data-testid={`toolbar-recall-${item.name}`}
                        onClick={() => {
                          setLayoutsOpen(false);
                          onRecallLayout(item.data);
                        }}
                      >
                        <Icon name="layers" size={13} />
                        <span>{item.name}</span>
                      </button>
                    ))
                  )}
                  <div className="menubar-sep" role="separator" />
                  <button
                    role="menuitem"
                    data-testid="toolbar-save-layout"
                    onClick={() => {
                      setLayoutsOpen(false);
                      document.dispatchEvent(new CustomEvent('tw:layouts'));
                    }}
                  >
                    <Icon name="save" size={13} />
                    <span>Save / manage layouts…</span>
                  </button>
                  <button
                    role="menuitem"
                    data-testid="toolbar-reset-layout"
                    onClick={() => {
                      setLayoutsOpen(false);
                      document.dispatchEvent(new CustomEvent('tw:reset-layout'));
                    }}
                  >
                    <Icon name="grid" size={13} />
                    <span>Reset layout</span>
                  </button>
                </div>
              )}
            </span>
          </>
        )}
        <button data-testid="btn-palette" className="tw-btn-icon" onClick={() => document.dispatchEvent(new CustomEvent('tw:palette'))} title="Search commands (Ctrl+K)" aria-label="Search commands">
          <Icon name="search" size={13} />
          <span className="toolbar-hide-sm">Search commands</span>
        </button>
        <button data-testid="btn-export" className="tw-btn-icon" onClick={run('file.export')} title="Export game">
          <Icon name="export" size={13} />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}

export function EditorShell() {
  const theme = useApp((s) => s.theme);
  const ws = useApp((s) => s.workspace);
  const mode = useApp((s) => s.mode);
  const navigating = useApp((s) => s.navigating);
  const renderMode = useApp((s) => s.renderMode);
  const scriptsRestricted = useApp((s) => s.scriptsRestricted);
  const [overrides, setKeys] = useShortcuts();
  useKeyDispatcher(overrides);
  const apiRef = useRef<DockviewApi | null>(null);
  const currentMode = useRef<RenderMode>(renderMode);
  const layouts = useRef<Partial<Record<RenderMode, Layout>>>({});
  const [saved, setSaved] = useState<NamedLayout[]>([]);
  const [manage, setManage] = useState(false);
  const [sideDockMode, setSideDockMode] = useState<SideDockCollapseMode>('none');
  const sideDockModeRef = useRef<SideDockCollapseMode>('none');
  const stashedSidePanelsRef = useRef(new Map<string, { id: string; width: number; height: number }>());
  const autoCollapsedRef = useRef(false);
  const suppressAutoCollapseRef = useRef(false);
  const saveTimer = useRef<number | undefined>(undefined);
  const activeSub = useRef<{ dispose(): void } | null>(null);
  const sideDocksCollapsed = sideDockMode !== 'none';

  const setSideCollapseMode = (mode: SideDockCollapseMode, auto = false): void => {
    sideDockModeRef.current = mode;
    autoCollapsedRef.current = mode !== 'none' ? auto : false;
    setSideDockMode(mode);
    if (apiRef.current) {
      suppressAutoCollapseRef.current = true;
      try {
        applySideDockVisibility(apiRef.current, mode, stashedSidePanelsRef.current);
      } finally {
        suppressAutoCollapseRef.current = false;
      }
    }
  };

  useEffect(() => {
    const manageLayouts = (): void => setManage(true);
    const reset = (): void => {
      const api = apiRef.current;
      if (!api) return;
      stashedSidePanelsRef.current.clear();
      sideDockModeRef.current = 'none';
      autoCollapsedRef.current = false;
      setSideDockMode('none');
      api.clear();
      buildDefault(api, store.state.renderMode);
      delete layouts.current[currentMode.current];
    };
    const show = (e: Event): void => {
      store.set({ workspace: 'world' });
      const id = (e as CustomEvent<string>).detail;
      const api = apiRef.current;
      if (!api) return;
      if (SIDE_DOCK_PANEL_IDS.has(id) && sideDockModeRef.current !== 'none') {
        setSideCollapseMode('none', false);
      }
      placePanel(api, id);
      api.getPanel(id)?.api.setActive();
    };
    const onResize = (): void => {
      const api = apiRef.current;
      if (!api) return;
      cancelDefaultSizeRaf(api);
      defaultSizeRaf.set(api, window.requestAnimationFrame(() => {
        defaultSizeRaf.delete(api);
        if (dockApi === api && sideDockModeRef.current === 'none') enforceCompactDockProportions(api);
      }));
    };
    document.addEventListener('tw:layouts', manageLayouts);
    document.addEventListener('tw:reset-layout', reset);
    document.addEventListener('tw:show-panel', show);
    window.addEventListener('resize', onResize);
    void assistant.init();
    return () => {
      document.removeEventListener('tw:layouts', manageLayouts);
      document.removeEventListener('tw:reset-layout', reset);
      document.removeEventListener('tw:show-panel', show);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  useEffect(() => {
    if (mode === 'play') {
      const api = apiRef.current;
      if (api?.hasMaximizedGroup() && !api.getPanel('viewport')?.api.isMaximized()) api.exitMaximizedGroup();
      api?.getPanel('viewport')?.api.setActive();
    }
  }, [mode]);

  useEffect(() => {
    const api = apiRef.current;
    if (!api || !api.panels.length || currentMode.current === renderMode) return;
    if (sideDockModeRef.current !== 'none') setSideCollapseMode('none', false);
    layouts.current[currentMode.current] = api.toJSON();
    currentMode.current = renderMode;
    const layout = layouts.current[renderMode];
    if (layout) restoreDock(api, layout);
    else swapModePanels(api, renderMode);
    stopPanels.current?.();
    stopPanels.current = syncPluginPanels(api);
  }, [renderMode]);

  const stopPanels = useRef<(() => void) | null>(null);
  const layoutSub = useRef<{ dispose(): void } | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        window.clearTimeout(saveTimer.current);
        layoutSub.current?.dispose();
        layoutSub.current = null;
        activeSub.current?.dispose();
        activeSub.current = null;
        stopPanels.current?.();
        stopPanels.current = null;
        cancelDefaultSizeRaf(apiRef.current);
        if (dockApi === apiRef.current) dockApi = null;
        apiRef.current = null;
      };
    },
    [],
  );

  const onReady = (e: DockviewReadyEvent): void => {
    layoutSub.current?.dispose();
    layoutSub.current = null;
    activeSub.current?.dispose();
    activeSub.current = null;
    apiRef.current = e.api;
    dockApi = e.api;
    void api().settings.get().then((s) => {
      if (!mounted.current || apiRef.current !== e.api) return;
      const saved = s.layout as { version?: number; modes?: Partial<Record<RenderMode, Layout>>; data?: Layout } | undefined;
      if (saved?.version === LAYOUT_VERSION && saved.modes) layouts.current = saved.modes;
      if (saved?.version === 15 && saved.data?.panels) {
        layouts.current[saved.data.panels.sceneTree ? '3d' : '2d'] = saved.data;
      }
      if (Array.isArray(s.namedLayouts)) setSaved(s.namedLayouts);
      currentMode.current = store.state.renderMode;
      restoreDock(e.api, layouts.current[currentMode.current]);
      stopPanels.current?.();
      stopPanels.current = syncPluginPanels(e.api);
      activeSub.current?.dispose();
      activeSub.current = e.api.onDidActivePanelChange(({ panel }) => {
        if (!panel || suppressAutoCollapseRef.current) return;
        const vpGroup = e.api.getPanel('viewport')?.group;
        if (!vpGroup || panel.group !== vpGroup) return;
        const autoMode = AUTO_COLLAPSE_MODE[panel.id];
        if (autoMode) {
          if (sideDockModeRef.current === 'none' || autoCollapsedRef.current) {
            setSideCollapseMode(autoMode, true);
          }
        } else if (autoCollapsedRef.current) {
          setSideCollapseMode('none', false);
        }
      });
      layoutSub.current?.dispose();
      layoutSub.current = e.api.onDidLayoutChange(() => {
        if (sideDockModeRef.current !== 'none') return;
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
          if (!mounted.current || apiRef.current !== e.api || sideDockModeRef.current !== 'none') return;
          void store.saveSetting('layout', { version: LAYOUT_VERSION, modes: { ...layouts.current, [currentMode.current]: e.api.toJSON() } });
        }, 600);
      });
    });
  };

  const recallLayout = (layout: Layout): void => {
    const dock = apiRef.current;
    if (!dock) return;
    stashedSidePanelsRef.current.clear();
    setSideCollapseMode('none', false);
    restoreDock(dock, layout);
    stopPanels.current?.();
    stopPanels.current = syncPluginPanels(dock);
  };

  return (
    <div className="shell" data-testid="editor-shell" inert={navigating}>
      <MenuBar />
      <Toolbar
        saved={saved}
        onRecallLayout={recallLayout}
        sideDocksCollapsed={sideDocksCollapsed}
        onToggleSideDocks={() => setSideCollapseMode(sideDockModeRef.current === 'none' ? 'both' : 'none', false)}
      />
      <main className="dock" style={ws === 'world' ? undefined : { display: 'none' }}>
        <DockviewReact rightHeaderActionsComponent={MaximizeTab} className={`dockview-theme-${theme}`} components={components} onReady={onReady} />
      </main>
      {ws === 'mocap' && <MocapStudioView />}
      {ws === 'anim3d' && <Animator3DView />}
      {ws === 'sprites' && <StudioView />}
      {ws === 'ui' && <UiDesigner />}
      {ws === 'code' && (scriptsRestricted ? (
        <div className="panel">
          <p>This folder’s scripts are disabled.</p>
          <button onClick={() => void store.trustProjectScripts()}>Trust project scripts…</button>
        </div>
      ) : (
        <Suspense fallback={<p className="hint">Loading the code editor...</p>}>
          <CodeView />
        </Suspense>
      ))}
      <StatusBar extra={<PanelsMenu />} />
      <Toasts />
      <CommandPalette overrides={overrides} />
      <ShortcutsDialog overrides={overrides} setKeys={setKeys} />
      {manage && apiRef.current && <LayoutDialog dock={apiRef.current} mode={renderMode} saved={saved} update={setSaved}
        recall={recallLayout} close={() => setManage(false)} />}
      <NewSceneDialog />
      <RecoveryDialog />
      <ConnectDialog />
      <ExportDialog />
      <ModelImporterModal />
      <TutorialCard />
    </div>
  );
}

export { viewportRef };
