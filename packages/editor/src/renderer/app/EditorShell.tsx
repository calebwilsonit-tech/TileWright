import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { DockviewReact, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { api } from '../project/api';
import { useApp, store } from './store';
import { COMMANDS, viewportRef } from './commands';
import { CommandPalette, NewSceneDialog, RecoveryDialog, ShortcutsDialog, StatusBar, Toasts, useKeyDispatcher, useShortcuts } from './Chrome';
import { ViewportPanel } from '../panels/ViewportPanel';
import { SceneTreePanel } from '../panels/SceneTreePanel';
import { MocapStudioView } from '../mocap/MocapStudioView';
import { Animator3DView } from '../mocap/Animator3DView';
import { ModelImporterModal } from '../panels/ModelImporterModal';
import { ToolsPanel } from '../panels/ToolsPanel';
import { TilesPanel } from '../panels/TilesPanel';
import { InspectorPanel } from '../panels/InspectorPanel';
import { LayersPanel } from '../panels/LayersPanel';
import { ConsolePanel, HistoryPanel, ProblemsPanel, TracePanel, useProblems } from '../panels/BottomPanels';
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
import { openUpdateDialog, useUpdateStatus } from './UpdateDialog';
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

const LAYOUT_VERSION = 14;

/**
 * Every panel of the world workspace and its usual place: next to (`ref`, `dir`) another panel, the first that is open of
 * those named. The default layout is built from this, and a panel that was closed comes back to it.
 */
export const PANELS: { id: string; title: string; ref?: string[]; dir?: 'left' | 'right' | 'below' | 'within'; size?: number }[] = [
  { id: 'viewport', title: 'Viewport' },
  { id: 'sceneTree', title: '3D Scene Tree', ref: ['viewport'], dir: 'left', size: 260 },
  { id: 'tools', title: 'Tools', ref: ['sceneTree', 'viewport'], dir: 'within', size: 260 },
  { id: 'tiles', title: 'Tiles', ref: ['sceneTree', 'tools'], dir: 'below', size: 230 },
  { id: 'assets', title: 'Assets', ref: ['tiles', 'tools'], dir: 'within' },
  { id: 'inspector', title: 'Inspector', ref: ['viewport'], dir: 'right', size: 340 },
  { id: 'layers', title: 'Layers', ref: ['inspector', 'history', 'assistant'], dir: 'within' },
  { id: 'history', title: 'History', ref: ['inspector', 'layers', 'assistant'], dir: 'within' },
  { id: 'assistant', title: 'Claude', ref: ['inspector', 'layers', 'history'], dir: 'within' },
  { id: 'problems', title: 'Problems', ref: ['viewport'], dir: 'below', size: 190 },
  { id: 'console', title: 'Console', ref: ['problems', 'trace', 'events'], dir: 'within' },
  { id: 'trace', title: 'What fired', ref: ['problems', 'console'], dir: 'within' },
  { id: 'events', title: 'Events', ref: ['problems', 'console'], dir: 'within' },
  { id: 'graphs', title: 'Graph', ref: ['problems', 'console'], dir: 'within' },
  { id: 'structures', title: 'Structures', ref: ['problems', 'console'], dir: 'within' },
  { id: 'library', title: 'Library', ref: ['problems', 'console'], dir: 'within' },
  { id: 'hub', title: 'Hub', ref: ['problems', 'console'], dir: 'within' },
  { id: 'story', title: 'Story', ref: ['problems', 'console'], dir: 'within' },
  { id: 'data', title: 'Data', ref: ['problems', 'console'], dir: 'within' },
  { id: 'generate', title: 'Generate', ref: ['problems', 'console'], dir: 'within' },
  { id: 'playbot', title: 'Playbot', ref: ['problems', 'console'], dir: 'within' },
  { id: 'mixer', title: 'Mixer', ref: ['problems', 'console'], dir: 'within' },
];

/** Put a panel in its usual place (next to the first of its neighbours that is open; beside the viewport if none is). */
function placePanel(api: DockviewApi, id: string): void {
  const spec = PANELS.find((p) => p.id === id);
  if (!spec || api.getPanel(id)) return;
  const ref = spec.ref?.find((r) => api.getPanel(r));
  const fallback = api.getPanel('viewport') ? 'viewport' : api.panels[0]?.id;
  const position = ref ? { referencePanel: ref, direction: spec.dir ?? 'within' } : fallback ? { referencePanel: fallback, direction: spec.dir && spec.dir !== 'within' ? spec.dir : ('right' as const) } : undefined;
  api.addPanel({
    id,
    component: id,
    title: spec.title,
    ...(id === 'viewport' ? { renderer: 'always' as const } : {}),
    ...(position ? { position } : {}),
    ...(spec.size && (spec.dir === 'left' || spec.dir === 'right') ? { initialWidth: spec.size } : {}),
    ...(spec.size && spec.dir === 'below' ? { initialHeight: spec.size } : {}),
  });
}

function buildDefault(api: DockviewApi): void {
  for (const p of PANELS) placePanel(api, p.id);
  api.getPanel(store.state.renderMode === '2d' ? 'tools' : 'sceneTree')?.api.setActive();
  api.getPanel('tiles')?.api.setActive();
  api.getPanel('inspector')?.api.setActive();
  api.getPanel('problems')?.api.setActive();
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
        <div role="menu" className="menu" data-testid="panels-menu" style={{ position: 'absolute', right: 0, bottom: '100%', zIndex: 50, minWidth: 190, background: 'var(--panel)', border: '1px solid var(--line)', padding: 4 }}>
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

/** "v0.1.0" for a tagged release, "v0.1.0 (a1b2c3d)" for a build made between releases: which Tilewright this is. */
function useBuildLabel(): { text: string; title: string } {
  const [info, setInfo] = useState<{ version: string; commit?: string; release?: boolean; builtAt?: string } | null>(null);
  useEffect(() => {
    void api().info().then(setInfo).catch(() => undefined);
  }, []);
  if (!info) return { text: '', title: '' };
  const text = `v${info.version}${info.release || !info.commit ? '' : ` (${info.commit})`}`;
  const title = `Tilewright ${info.version}${info.commit ? `, commit ${info.commit}` : ''}${info.release ? ', a release' : ', a build between releases'}${info.builtAt ? `, built ${info.builtAt.slice(0, 16).replace('T', ' ')}` : ''}`;
  return { text, title };
}

function Toolbar() {
  const build = useBuildLabel();
  const update = useUpdateStatus();
  const project = useApp((s) => s.project);
  const scenePath = useApp((s) => s.scenePath);
  const mode = useApp((s) => s.mode);
  const paused = useApp((s) => s.paused);
  const hotReload = useApp((s) => s.hotReload);
  const theme = useApp((s) => s.theme);
  const uiStyle = useApp((s) => s.uiStyle);
  const ws = useApp((s) => s.workspace);
  useApp((s) => s.docVersion);
  const doc = store.doc;
  const problems = useProblems();
  const errors = problems.filter((p) => p.severity === 'error').length;
  const run = (id: string) => () => COMMANDS.find((c) => c.id === id)?.run();


  return (
    <header className="toolbar" data-testid="toolbar">
      <strong className="brand" title="Back to the project list" onClick={() => void store.requestCloseProject()}>
        Tilewright 3D
      </strong>
      {build.text && (
        <button
          className={`build-label${update.status === 'available' || update.status === 'ready' ? ' has-update' : ''}`}
          data-testid="build-label"
          title={update.status === 'available' ? `${build.title} — Tilewright v${update.latest} is available (click to update)` : `${build.title} — click to check for updates`}
          onClick={openUpdateDialog}
        >
          {build.text}
          {(update.status === 'available' || update.status === 'ready') && ` · Update v${update.latest}`}
        </button>
      )}
      <span className="project-name" data-testid="project-name">
        {project?.project.name}
      </span>
      <nav className="workspaces" aria-label="Editors">
        <button data-testid="btn-ws-world" className={ws === 'world' ? 'on' : ''} aria-pressed={ws === 'world'} onClick={() => store.set({ workspace: 'world' })} title="Build the 3D/2D world (Ctrl+1)" disabled={mode === 'play'}>
          World
        </button>
        <button data-testid="btn-ws-mocap" className={ws === 'mocap' ? 'on' : ''} aria-pressed={ws === 'mocap'} onClick={() => store.set({ workspace: 'mocap' })} title="Record and live-stream AI Face & Body Motion Capture">
          AI Mocap
        </button>
        <button data-testid="btn-ws-anim3d" className={ws === 'anim3d' ? 'on' : ''} aria-pressed={ws === 'anim3d'} onClick={() => store.set({ workspace: 'anim3d' })} title="Create 3D keyframe animations (Aim Gun, Sword, Walk, Idle) with sliders or webcam pose stamping">
          3D Anim
        </button>
        <button data-testid="btn-ws-sprites" className={ws === 'sprites' ? 'on' : ''} aria-pressed={ws === 'sprites'} onClick={() => store.set({ workspace: 'sprites' })} title="Draw and animate sprites (Ctrl+2)" disabled={mode === 'play'}>
          Sprites
        </button>
        <button data-testid="btn-ws-ui" className={ws === 'ui' ? 'on' : ''} aria-pressed={ws === 'ui'} onClick={() => store.set({ workspace: 'ui' })} title="Design the game's screens: menus, heads-up display, inventories (Ctrl+4)" disabled={mode === 'play'}>
          UI
        </button>
        <button data-testid="btn-ws-code" className={ws === 'code' ? 'on' : ''} aria-pressed={ws === 'code'} onClick={() => store.set({ workspace: 'code' })} title="Write scripts in code (Ctrl+3)">
          Code
        </button>
      </nav>
      {ws === 'world' && mode === 'edit' && (
        <>
          <select data-testid="scene-select" aria-label="Scene" value={scenePath ?? ''} onChange={(e) => void store.openScene(e.target.value)}>
            {project?.project.scenes.map((s) => (
              <option key={s} value={s}>
                {s.replace(/^scenes\//, '').replace(/\.scene\.json$/, '')}
              </option>
            ))}
          </select>
          <button data-testid="btn-new-scene" onClick={() => document.dispatchEvent(new CustomEvent('tw:new-scene'))} title="Add a new empty scene">
            + Scene
          </button>
          <span className="sep" />
          <button data-testid="btn-undo" onClick={run('edit.undo')} disabled={!doc?.history.canUndo} title={`Undo ${doc?.history.undoLabel ?? ''} (Ctrl+Z)`}>
            Undo
          </button>
          <button data-testid="btn-redo" onClick={run('edit.redo')} disabled={!doc?.history.canRedo} title={`Redo ${doc?.history.redoLabel ?? ''} (Ctrl+Y)`}>
            Redo
          </button>
          <button data-testid="btn-save" className={doc?.dirty ? 'primary' : ''} onClick={run('file.save')} title="Save the scene (Ctrl+S)">
            Save
          </button>
          <button data-testid="btn-export" onClick={run('file.export')} title="Make the game into a program you can give to other people">
            Export…
          </button>
        </>
      )}
      {(ws === 'world' || ws === 'code' || ws === 'ui') && (
        <>
          <span className="sep" />
          {mode === 'edit' ? (
            <>
              <button
                data-testid="btn-play"
                className="play"
                onClick={(e) => {
                  // the button turns into Pause: if it kept the keyboard, the game's first Space or Enter would press it
                  e.currentTarget.blur();
                  if (ws !== 'world') store.set({ workspace: 'world' });
                  store.play();
                }}
                title="Play the scene in the editor (F5)"
              >
                ▶ Play
              </button>
              <button data-testid="btn-run-window" aria-label="Run in a window" onClick={() => void store.runInWindow()} title="Run the game in a window of its own while you keep editing (F8). Press again to restart it with your latest edits.">
                Window
              </button>
              {ws === 'world' && (
                <button data-testid="btn-play-here" onClick={(e) => (e.currentTarget.blur(), run('play.fromHere')())} title="Play starting at the cell under the mouse (Ctrl+Enter)">
                  ▶ From here
                </button>
              )}
            </>
          ) : (
            <>
              <button data-testid="btn-pause" onClick={(e) => (e.currentTarget.blur(), store.togglePause())} aria-pressed={paused} title="Pause or resume (F6)">
                {paused ? '▶ Resume' : '❚❚ Pause'}
              </button>
              <button data-testid="btn-step" onClick={() => store.step()} title="Advance one frame (F10)">
                ⏭ Step
              </button>
              <button data-testid="btn-hot-reload" onClick={() => store.requestHotReload()} title="Put the edits you made while playing into the running game (F7). Objects go back to their start; you, your items, flags and health stay.">
                ↻ Apply edits
              </button>
              <label className="field check inline" title="Reload the game a moment after every edit you make while it runs">
                <input data-testid="chk-hot-reload" type="checkbox" checked={hotReload} onChange={(e) => store.setHotReload(e.target.checked)} />
                <span>As I edit</span>
              </label>
              <button data-testid="btn-stop" className="stop" onClick={() => store.stop()} title="Stop and return to editing (Shift+F5 or Esc)">
                ■ Stop
              </button>
            </>
          )}
        </>
      )}
      <span className="grow" />
      <span className={`problem-count${errors > 0 ? ' bad' : ''}`} data-testid="problem-count" title="Problems found in this scene">
        {problems.length === 0 ? 'No problems' : `${problems.length} problem${problems.length > 1 ? 's' : ''}`}
      </span>
      <button data-testid="btn-palette" onClick={() => document.dispatchEvent(new CustomEvent('tw:palette'))} title="Find any command (Ctrl+K)">
        Commands…
      </button>
      <button onClick={() => document.dispatchEvent(new CustomEvent('tw:shortcuts'))}>Shortcuts</button>
      <button data-testid="btn-access" onClick={() => document.dispatchEvent(new CustomEvent('tw:accessibility'))} title="Accessibility: text size, colour-blind-safe colours, less motion">
        Aa
      </button>
      <button data-testid="btn-theme" onClick={() => store.setTheme(theme === 'dark' ? 'light' : 'dark')} title="Switch light / dark theme">
        {theme === 'dark' ? 'Light' : 'Dark'}
      </button>
      <button
        data-testid="btn-ui-style"
        className={uiStyle === 'studio' ? 'on' : ''}
        onClick={() => store.setUiStyle(uiStyle === 'studio' ? 'classic' : 'studio')}
        title="Switch between the Classic editor look and the refreshed Studio UI"
      >
        {uiStyle === 'studio' ? 'Classic UI' : 'Studio UI'}
      </button>
    </header>
  );
}

export function EditorShell() {
  const theme = useApp((s) => s.theme);
  const ws = useApp((s) => s.workspace);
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
      buildDefault(api);
      void store.saveSetting('layout', null);
    };
    const show = (e: Event): void => {
      store.set({ workspace: 'world' });
      const id = (e as CustomEvent<string>).detail;
      const api = apiRef.current;
      if (!api) return;
      // a closed panel comes back to its usual place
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
    const api = apiRef.current;
    if (!api || !projectDir || api.panels.length === 0) return;
    const leftPanel = renderMode === '2d' ? 'tools' : 'sceneTree';
    placePanel(api, leftPanel);
    api.getPanel(leftPanel)?.api.setActive();
  }, [projectDir, renderMode]);

  const stopPanels = useRef<(() => void) | null>(null);
  useEffect(() => () => stopPanels.current?.(), []);

  const onReady = (e: DockviewReadyEvent): void => {
    apiRef.current = e.api;
    dockApi = e.api;
    void api().settings.get().then((s) => {
      const saved = s.layout as { version?: number; data?: unknown } | null | undefined;
      let restored = false;
      if (saved && saved.version === LAYOUT_VERSION && saved.data) {
        try {
          e.api.fromJSON(saved.data as Parameters<DockviewApi['fromJSON']>[0]);
          restored = e.api.panels.length >= 6;
        } catch {
          restored = false;
        }
      }
      if (!restored) {
        e.api.clear();
        buildDefault(e.api);
      }
      const leftPanel = store.state.renderMode === '2d' ? 'tools' : 'sceneTree';
      placePanel(e.api, leftPanel);
      e.api.getPanel(leftPanel)?.api.setActive();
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
      <Toolbar />
      <div className="dock" style={ws === 'world' ? undefined : { display: 'none' }}>
        <DockviewReact className={`dockview-theme-${theme}`} components={components} onReady={onReady} />
      </div>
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
