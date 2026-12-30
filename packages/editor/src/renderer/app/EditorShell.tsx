import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { DockviewReact, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { api } from '../project/api';
import { useApp, store, type RenderMode } from './store';
import { COMMANDS, viewportRef } from './commands';
import { CommandPalette, NewSceneDialog, RecoveryDialog, ShortcutsDialog, StatusBar, Toasts, useKeyDispatcher, useShortcuts } from './Chrome';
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

const LAYOUT_VERSION = 15;

/**
 * Every panel of the world workspace and where it docks when opened.
 * Core panels (Scene/Tools, Viewport, Inspector, Assets, Console, Problems) open by default.
 * Authoring tools (Events, Graph, Story, Data, Mixer, Playbot, etc.) open as full-size tabs over the Viewport.
 */
export const PANELS: { id: string; title: string; ref?: string[]; dir?: 'left' | 'right' | 'below' | 'within'; size?: number }[] = [
  { id: 'viewport', title: 'Viewport' },
  { id: 'sceneTree', title: '3D Scene Tree', ref: ['viewport'], dir: 'left', size: 224 },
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

/** Put a panel in its usual place (next to the first of its neighbours that is open; beside the viewport if none is). */
function placePanel(api: DockviewApi, id: string): void {
  const spec = PANELS.find((p) => p.id === id);
  if (!spec || api.getPanel(id)) return;
  const ref = spec.ref?.find((r) => api.getPanel(r));
  const fallback = api.getPanel('viewport') ? 'viewport' : api.panels[0]?.id;
  // If `tools` docks next to an already-open `sceneTree`, share its left group instead of splitting a second left column
  const dir = id === 'tools' && ref === 'sceneTree' ? 'within' : (spec.dir ?? 'within');
  const position = ref
    ? { referencePanel: ref, direction: dir }
    : fallback
      ? { referencePanel: fallback, direction: spec.dir && spec.dir !== 'within' ? spec.dir : ('right' as const) }
      : undefined;
  api.addPanel({
    id,
    component: id,
    title: spec.title,
    ...(id === 'viewport' ? { renderer: 'always' as const } : {}),
    ...(position ? { position } : {}),
    ...(spec.size && (dir === 'left' || dir === 'right') ? { initialWidth: spec.size } : {}),
    ...(spec.size && dir === 'below' ? { initialHeight: spec.size } : {}),
  });
}

function buildDefault(api: DockviewApi, renderMode: RenderMode = store.state.renderMode): void {
  const ids = renderMode === '2d' ? DEFAULT_PANELS_2D : DEFAULT_PANELS_3D;
  for (const id of ids) placePanel(api, id);
  const leftId = renderMode === '2d' ? 'tools' : 'sceneTree';
  const applySizes = (): void => {
    const w = api.width || window.innerWidth;
    const h = api.height || window.innerHeight;
    api.getPanel(leftId)?.group.api.setSize({ width: Math.min(220, Math.round(w * 0.16)) });
    api.getPanel('inspector')?.group.api.setSize({ width: Math.min(280, Math.round(w * 0.2)) });
    api.getPanel('assets')?.group.api.setSize({ height: Math.min(180, Math.round(h * 0.22)) });
  };
  applySizes();
  window.requestAnimationFrame(applySizes);
  api.getPanel(leftId)?.api.setActive();
  api.getPanel('inspector')?.api.setActive();
  api.getPanel('assets')?.api.setActive();
  api.getPanel('viewport')?.api.setActive();
}

/** Keep mode-specific left panels clean: 3D shows Scene Tree, 2D shows Tools & Tiles. */
function syncModeLeftPanels(api: DockviewApi, renderMode: RenderMode): void {
  if (renderMode === '3d') {
    const tools = api.getPanel('tools');
    if (tools) api.removePanel(tools);
    const tiles = api.getPanel('tiles');
    if (tiles) api.removePanel(tiles);
    placePanel(api, 'sceneTree');
    api.getPanel('sceneTree')?.group.api.setSize({ width: 224 });
    api.getPanel('sceneTree')?.api.setActive();
  } else {
    const tree = api.getPanel('sceneTree');
    if (tree) api.removePanel(tree);
    placePanel(api, 'tools');
    placePanel(api, 'tiles');
    api.getPanel('tools')?.group.api.setSize({ width: 224 });
    api.getPanel('tools')?.api.setActive();
  }
}

/** The open layout, for the Panels menu (the dock is made once per window). */
let dockApi: DockviewApi | null = null;

/** The Panels menu: every panel (ticked when open; a click shows it, bringing it back if it was closed), and a reset. */
function PanelsMenu() {
  const [open, setOpen] = useState(false);
  const [, bump] = useState(0);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('[data-panels-menu]')) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const shown = new Set(dockApi?.panels.map((p) => p.id) ?? []);
  return (
    <span className="panels-menu" data-panels-menu style={{ position: 'relative' }}>
      <button className="statusbar-btn" data-testid="btn-panels" aria-haspopup="menu" aria-expanded={open} onClick={() => (setOpen(!open), bump((n) => n + 1))} title="Show any panel, including ones you closed; or put them all back where they started">
        Panels
      </button>
      {open && (
        <div role="menu" className="menu" data-testid="panels-menu" style={{ position: 'absolute', right: 0, bottom: '100%', zIndex: 50, minWidth: 190, maxHeight: '70vh', overflowY: 'auto', background: 'var(--panel)', border: '1px solid var(--line)', padding: 4 }}>
          {PANELS.map((p) => (
            <button key={p.id} role="menuitemcheckbox" aria-checked={shown.has(p.id)} data-testid={`panels-${p.id}`} style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => (document.dispatchEvent(new CustomEvent('tw:show-panel', { detail: p.id })), setOpen(false))}>
              {shown.has(p.id) ? '✓ ' : '\u2003'}
              {p.title}
            </button>
          ))}
          <hr />
          <button role="menuitem" data-testid="panels-reset" style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => (document.dispatchEvent(new CustomEvent('tw:reset-layout')), setOpen(false))}>
            Reset layout
          </button>
        </div>
      )}
    </span>
  );
}

function Toolbar() {
  const mode = useApp((s) => s.mode);
  const paused = useApp((s) => s.paused);
  const hotReload = useApp((s) => s.hotReload);
  const ws = useApp((s) => s.workspace);
  const renderMode = useApp((s) => s.renderMode);
  const run = (id: string) => () => COMMANDS.find((c) => c.id === id)?.run();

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
  const projectDir = useApp((s) => s.project?.dir);
  const renderMode = useApp((s) => s.renderMode);
  const scriptsRestricted = useApp((s) => s.scriptsRestricted);
  const [overrides, setKeys] = useShortcuts();
  useKeyDispatcher(overrides);
  const apiRef = useRef<DockviewApi | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const reset = (): void => {
      const api = apiRef.current;
      if (!api) return;
      api.clear();
      buildDefault(api, store.state.renderMode);
      void store.saveSetting('layout', null);
    };
    const show = (e: Event): void => {
      store.set({ workspace: 'world' });
      const id = (e as CustomEvent<string>).detail;
      const api = apiRef.current;
      if (!api) return;
      placePanel(api, id);
      api.getPanel(id)?.api.setActive();
    };
    document.addEventListener('tw:reset-layout', reset);
    document.addEventListener('tw:show-panel', show);
    void assistant.init();
    return () => {
      document.removeEventListener('tw:reset-layout', reset);
      document.removeEventListener('tw:show-panel', show);
    };
  }, []);

  useEffect(() => {
    if (mode === 'play') apiRef.current?.getPanel('viewport')?.api.setActive();
  }, [mode]);

  useEffect(() => {
    const api = apiRef.current;
    if (!api || !projectDir || api.panels.length === 0) return;
    syncModeLeftPanels(api, renderMode);
  }, [projectDir, renderMode]);

  const stopPanels = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      window.clearTimeout(saveTimer.current);
      stopPanels.current?.();
    },
    [],
  );

  const onReady = (e: DockviewReadyEvent): void => {
    apiRef.current = e.api;
    dockApi = e.api;
    void api().settings.get().then((s) => {
      const saved = s.layout as { version?: number; data?: unknown } | null | undefined;
      let restored = false;
      if (saved && saved.version === LAYOUT_VERSION && saved.data) {
        try {
          e.api.fromJSON(saved.data as Parameters<DockviewApi['fromJSON']>[0]);
          restored = e.api.panels.length >= 4 && Boolean(e.api.getPanel('viewport'));
        } catch {
          restored = false;
        }
      }
      if (!restored) {
        e.api.clear();
        buildDefault(e.api, store.state.renderMode);
      } else {
        syncModeLeftPanels(e.api, store.state.renderMode);
      }
      stopPanels.current?.();
      stopPanels.current = syncPluginPanels(e.api);
      e.api.onDidLayoutChange(() => {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => void store.saveSetting('layout', { version: LAYOUT_VERSION, data: e.api.toJSON() }), 600);
      });
    });
  };

  return (
    <div className="shell" data-testid="editor-shell" inert={navigating}>
      <MenuBar />
      <Toolbar />
      <main className="dock" style={ws === 'world' ? undefined : { display: 'none' }}>
        <DockviewReact className={`dockview-theme-${theme}`} components={components} onReady={onReady} />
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
