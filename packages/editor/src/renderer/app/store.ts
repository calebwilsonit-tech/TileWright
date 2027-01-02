import { useSyncExternalStore } from 'react';
import {
  C3D,
  LEVEL_HEIGHT_3D,
  SLOPE,
  engineTooOld,
  expandEntities,
  extractPrefab,
  makeCamera3D,
  makeHumanoidAppearance,
  makeLight3D,
  makeMesh3D,
  makeParticles3D,
  makeSprite3D,
  makeSpriteRig3D,
  makeTransform3D,
  InflatedSpriteAvatar,
  exportObject3DToGlb,
  makeDemoSpriteRigImage,
  spriteDataToRgba,
  mocapHub,
  type CrashReport,
  type InputRecording,
  resolveInstance,
  type CutsceneData,
  type DialogueData,
  type EntityData,
  type MocapClip,
  type PrefabData,
  type SceneData,
  type SlopeDir,
} from '@tilewright/runtime';
import {
  deleteMocapClip as deleteMocapClipFile,
  importModel3DFile,
  importModel3DFromUrl as importModel3DFromUrlFile,
  importVoiceAudioFile,
  listAudioAssets,
  listModels3D,
  loadMocapClips as loadMocapClipFiles,
  resolveProjectAudioUrl,
  saveAvatarFacePhoto,
  saveMocapAudioBlob,
  saveMocapClip as saveMocapClipFile,
  saveModel3DBytes,
} from '../project/mocap';
import { listGarments, type ProjectGarment } from '../project/garments';
import {
  checkMissingTexturePaths,
  collectMaterialTexturePaths,
  importTextureFile,
  listProjectTextures,
  normalizeRelativeAssetPath,
} from '../project/textures';
import { EditorDoc } from '../model/doc';
import { isWallTile } from '../model/layers';
import { cubeSlot, type HotbarSlot } from '../tools/block-edit';
import { loadLanguages } from '../project/localization';
import { api, joinPath } from '../project/api';
import { ProjectScriptTrust } from '../project/trust';
import { resolveUnsaved } from './unsaved';
import { applyAccessibility, cleanAccessibility } from './accessibility';
import { assetFs } from '../project/assetFs';
import { deletePrefab, loadAllPrefabs, prefabNameProblem, savePrefab } from '../project/prefabs';
import { deleteStructure, loadStructures, saveStructure } from '../project/structures';
import { structureNameProblem, type Region, type Structure } from '../structures/structure';
import { analyseLevel, analysePushPuzzles, type LevelIssue } from '@tilewright/playbot';
import { checkProject, usesGridPaths, type ProjectProblem } from '../project/check';
import { deletePlaythrough, listPlaythroughs, loadPlaythrough, nextPlaythroughName, savePlaythrough } from '../project/playthroughs';
import { Game, newPlaythrough, replayPlaythrough, type GameSetup } from '@tilewright/playbot';
import { dataKinds, dataKnown, eventsToScript, hudPieceKinds, setActivePacks, setProjectLayers, syncCustomBlocks, useProject, type DataKnown, type ProjectKnown } from '@tilewright/behaviors';
import { reloadScripts, type BreakHit, type ScriptProblemEntry } from '../code/script-manager';
import { deleteScript as deleteScriptFile, loadScripts as loadScriptFiles, saveScript as saveScriptFile } from '../project/scripts';
import { setPlayerRequired } from '../model/validate';
import { deleteComponent, deleteCustomBehavior, deleteTable, loadComponents, loadCustomBehaviors, loadEventDefs, loadTables, saveComponent, saveCustomBehavior, saveEventDefs, saveTable } from '../project/blocks';
import { loadProjectInput, loadUiDoc, loadUiLayout, saveProjectInput, saveUiDoc, saveUiLayout, storyNameProblem } from '../project/story';
import { deleteCutscene, deleteDialogue, loadCutscenes, loadData, loadDialogues, loadSkins, loadWorldMap, saveAllData, saveCutscene, saveData, saveDialogue, saveSkins, saveWorldMap } from '../project/story';
import {
  UserError,
  autosaveScene,
  clearAutosave,
  createProject,
  loadScene,
  openProject,
  readAutosave,
  safeFolderName,
  saveProject,
  saveScene,
  scenePathFor,
  type OpenProject,
  type ProjectFs,
} from '../project/io';
import { DEFAULT_TILESET, emptyUiDoc, type UiDoc, defaultUiLayout, completeLayout, type CustomBehaviorData, type CustomComponentData, type EventDef, type TableData, emptyProjectInput, groupOf, newScene, pauseButtonRow, compatOf, tilesetFromList, type AutotileRuleData, type ProjectData, type ProjectInput, type UiLayout, type SkinData, type WorldMapData, type TileDefData } from '@tilewright/runtime';

/** Everything the Story panel edits, as it is at one moment (the parts are replaced, never changed in place). */
interface StorySnapshot {
  data: Record<string, unknown[]>;
  dialogues: Map<string, DialogueData>;
  cutscenes: Map<string, CutsceneData>;
  skins: SkinData[];
  worldMap: WorldMapData | null;
}

interface StoryCommand {
  label: string;
  after: StorySnapshot;
  redo(): void;
  undo(): void;
}

export type ToolId =
  | 'plugin'
  | 'blocks'
  | 'select'
  | 'paint'
  | 'rect'
  | 'line'
  | 'fill'
  | 'eraser'
  | 'scatter'
  | 'stamp'
  | 'raise'
  | 'lower'
  | 'setheight'
  | 'smooth'
  | 'stairs'
  | 'ramp'
  | 'cliff'
  | 'pit'
  | 'water'
  | 'bridge'
  | 'block'
  | 'oneway'
  | 'walktest'
  | 'place'
  | 'region'
  | 'room'
  | 'corridor'
  | 'props'
  | 'wire'
  | 'attach'
  | 'blockbox'
  | 'structure'
  | 'patrol';

export interface ToolOptions {
  tile: number;
  size: number;
  height: number;
  density: number;
  slopeDir: SlopeDir;
  bridgeLevel: number;
  /** The blocker tool: first level it covers, and the level where it stops (0 = every height). */
  blockFrom: number;
  blockTo: number;
  prefab: string;
  /** Scatter props: the least distance between two of them (cells), and whether to keep off paths. */
  spacing: number;
  avoidPaths: boolean;
  /** The Attach tool: the sprite (a window, a torch...) to fix to a block face. */
  attachment: string;
  outline: boolean;
  edge: number;
  /** The Box select tool: the levels the box covers. */
  zFrom: number;
  zTo: number;
  /** The Blocks tool: what a click does. */
  blockMode: 'add' | 'replace' | 'face' | 'delete';
  /** The Blocks tool: the shape of the next block (a whole block, stairs or a ramp), the way stairs and ramps rise (0 north, 1 east, 2 south, 3 west) and whether bodies are stopped by it. */
  blockShape: 'cube' | 'stairs' | 'ramp';
  blockRot: 0 | 1 | 2 | 3;
  blockSolid: boolean;
  /** The Blocks tool: how many layers deep a Shift-drag builds. */
  blockHeight: number;
  /** The Blocks tool: the nine tiles of the hotbar (keys 1 to 9), and which slot the next new tile takes. */
  hotbar: HotbarSlot[];
  hotbarNext: number;
  /** The Plugin tool: which tool a plugin added is in use (its id). */
  pluginTool: string;
}

export interface ViewOptions {
  grid: boolean;
  collision: boolean;
  /** The collision colours as a walker at this level would meet them (null = at the floor of each cell). */
  collisionLevel: number | null;
  heightLabels: boolean;
  /** Trigger areas and solid objects. */
  triggers: boolean;
  /** Guard routes and view cones. */
  ai: boolean;
  /** How far lights reach. */
  lights: boolean;
  /** Draw order numbers. */
  depth: boolean;
  /** Show only the blocks below this level (0 = everything), to reach inner blocks. */
  slice: number;
  /** See through the world. */
  xray: boolean;
  /** Frame time and what is slow, while playing. */
  profiler: boolean;
  /** Which interface screens are open and which one handled the last press of Back, while playing. */
  screens: boolean;
  /** Gravity's direction, what each body touches, the boxes bodies are tested with and the line of sight that fades walls, while playing. */
  gravity: boolean;
  /** Wires between objects, lit while the game plays. */
  wires: boolean;
  ground: boolean;
  /** Tiles marked as walls. */
  walls: boolean;
  objects: boolean;
  /** Objects tagged decoration. */
  decoration: boolean;
  /** Objects that shine. */
  lightsLayer: boolean;
  regions: boolean;
}

export type Mode = 'edit' | 'play';
export type Workspace = 'world' | 'sprites' | 'code' | 'ui' | 'mocap' | 'anim3d';
export type RenderMode = '3d' | '2d';
export type GizmoMode = 'select' | 'translate' | 'rotate' | 'scale';

export interface Notice {
  id: number;
  kind: 'info' | 'warn' | 'error';
  text: string;
}

export interface AppState {
  screen: 'projects' | 'editor';
  /** Which editor is showing: the world, or the sprite studio. */
  workspace: Workspace;
  project: OpenProject | null;
  scenePath: string | null;
  tool: ToolId;
  options: ToolOptions;
  view: ViewOptions;
  locks: { ground: boolean; walls: boolean; objects: boolean; decoration: boolean; lightsLayer: boolean; regions: boolean };
  selection: string[];
  selectedRegion: string | null;
  mode: Mode;
  paused: boolean;
  theme: 'dark' | 'light';
  uiStyle: 'classic' | 'studio';
  notices: Notice[];
  log: { time: number; kind: Notice['kind']; text: string }[];
  recent: { dir: string; name: string; opened: number; thumbnail?: string }[];
  busy: boolean;
  navigating: boolean;
  projectsFolder: string;
  scriptsRestricted: boolean;
  /** Names of the project's prefabs. */
  prefabNames: string[];
  /** The box of blocks the Box select tool has marked (cells and levels), for copying, filling, hollowing and saving. */
  blockBox: Region | null;
  /** What the Place structure tool puts down: a saved structure or the copy on the clipboard, and its turns. */
  placing: { name: string; turns: number } | null;
  /** Saved structures (names), so panels re-render. */
  structureNames: string[];
  /** Bumped when items, dialogues or cutscenes change, so the Story panel re-renders. */
  storyVersion: number;
  /** Puzzle problems from the last check of the open scene. */
  analysis: { issues: LevelIssue[]; version: number; deep: boolean } | null;
  /** Problems from the last whole-project check. */
  projectCheck: { problems: ProjectProblem[]; at: number } | null;
  /** Why the game stopped, when it did. */
  runtimeError: CrashReport | null;
  /** Bumped when scripts change, so the Code panel and menus update. */
  scriptVersion: number;
  /** Scripts that did not compile, in plain English. */
  scriptProblems: ScriptProblemEntry[];
  /** Lines with breakpoints, by script name. */
  breakpoints: Record<string, number[]>;
  /** Set while the game is stopped at a breakpoint. */
  debugHit: { script: string; line: number } | null;
  /** Set while the game is stopped at a breakpoint on an event row, node or graph box. */
  logicHit: { text: string } | null;
  /** The logic graph open in the Graph panel. */
  graphId: string | null;
  /** The script the Code panel should show. */
  openScript: string | null;
  /** Saved playthroughs (recorded by playing or by the bot). */
  playthroughs: string[];
  /** What the bot and the checks reported, newest first. */
  botLog: { kind: 'info' | 'warn' | 'error'; text: string; time: number }[];
  /** Set while the wire dialog is open (two objects were just connected). */
  connect: { from: string; to: string } | null;
  testMode: boolean;
  /** Bumped whenever the document changes, so React panels re-render. */
  docVersion: number;
  /** While playing, reload the game with every edit (otherwise only when asked). */
  hotReload: boolean;
  /** Set when a crash left unsaved work behind. */
  recovery: { scene: ReturnType<EditorDoc['toScene']> } | null;
  /** Active viewport dimension mode ('3d' Three.js engine or classic '2d' isometric). */
  renderMode: RenderMode;
  /** Active 3D transform gizmo tool. */
  gizmoMode: GizmoMode;
  /** Transform gizmo coordinate space ('world' or 'local'). */
  gizmoSpace: 'world' | 'local';
  /** Active 3D terrain sculpting brush radius (m) and strength. */
  terrainBrush: { radius: number; strength: number };
  /** Saved AI motion-capture clips in assets/mocap/. */
  mocapClips: string[];
  /** Imported 3D models (.glb/.gltf/.vrm) in assets/models/. */
  models3d: string[];
  /** The clothes in assets/garments/. A new list each time they are looked at, so that whoever wears one is dressed again. */
  garments: ProjectGarment[];
  /** Voice / monologue audio files in assets/audio/. */
  audioAssets: string[];
  /** Image texture files discovered in project asset folders. */
  textureAssets: string[];
  /** Relative asset paths referenced by the scene that are missing or failed to load. */
  missingAssets: string[];
}

const initial: AppState = {
  screen: 'projects',
  workspace: 'world',
  project: null,
  scenePath: null,
  tool: 'select',
  options: {
    tile: 1,
    size: 1,
    height: 1,
    density: 0.3,
    slopeDir: SLOPE.E,
    bridgeLevel: 1,
    blockFrom: 0,
    blockTo: 0,
    prefab: 'crate',
    spacing: 1,
    avoidPaths: true,
    attachment: '',
    outline: false,
    edge: 1,
    blockMode: 'add',
    blockShape: 'cube',
    blockRot: 0,
    blockSolid: true,
    blockHeight: 2,
    hotbar: [1, 2, 3, 4, 5, 6].map(cubeSlot),
    hotbarNext: 0,
    pluginTool: '',
    zFrom: 0,
    zTo: 3,
  },
  view: { grid: true, collision: false, collisionLevel: null, heightLabels: false, triggers: false, ai: true, lights: false, depth: false, slice: 0, xray: false, profiler: false, screens: false, gravity: false, wires: true, ground: true, walls: true, objects: true, decoration: true, lightsLayer: true, regions: true },
  locks: { ground: false, walls: false, objects: false, decoration: false, lightsLayer: false, regions: false },
  selection: [],
  selectedRegion: null,
  mode: 'edit',
  paused: false,
  theme: 'dark',
  uiStyle: 'classic',
  notices: [],
  log: [],
  recent: [],
  busy: false,
  navigating: false,
  projectsFolder: '',
  scriptsRestricted: false,
  prefabNames: [],
  blockBox: null,
  placing: null,
  structureNames: [],
  storyVersion: 0,
  hotReload: false,
  analysis: null,
  projectCheck: null,
  runtimeError: null,
  scriptVersion: 0,
  scriptProblems: [],
  breakpoints: {},
  debugHit: null,
  logicHit: null,
  graphId: null,
  openScript: null,
  playthroughs: [],
  botLog: [],
  connect: null,
  testMode: false,
  docVersion: 0,
  recovery: null,
  renderMode: '3d',
  gizmoMode: 'translate',
  gizmoSpace: 'world',
  terrainBrush: { radius: 3.0, strength: 0.35 },
  mocapClips: [],
  models3d: [],
  garments: [],
  audioAssets: [],
  textureAssets: [],
  missingAssets: [],
};

export const realFs: ProjectFs = {
  read: (f) => api().fs.read(f),
  write: (f, t) => api().fs.write(f, t),
  writeBinary: (f, b) => api().fs.writeBinary(f, b),
  exists: (f) => api().fs.exists(f),
  remove: (f) => api().fs.remove(f),
};

type Listener = () => void;
const NO_SCRIPTS: ReadonlyMap<string, string> = new Map();

/**
 * App-wide state. Panels read it with `useApp`, tools and commands change it with `set`.
 * The open document (`doc`) lives beside it because it has its own change events and history.
 */
class AppStore {
  state: AppState = initial;
  doc: EditorDoc | null = null;
  clipboard: EntityData[] = [];
  /** The project's prefabs (reusable objects). */
  prefabs = new Map<string, PrefabData>();
  /** Where the camera should look next (set by "go to" links in the Problems panel). */
  focusRequest: { x: number; y: number; token: number } | null = null;
  /** "Play from here" start position. */
  playFrom: { x: number; y: number } | null = null;
  /** Bumped to ask the viewport to step one frame while paused. */
  stepToken = 0;
  /** Bumped to ask the running game to reload with the edits made while it runs. */
  hotToken = 0;
  private hotTimer: number | undefined;
  private listeners = new Set<Listener>();
  private unsubDoc: (() => void) | null = null;
  private unsubProjectWatch: (() => void) | null = null;
  private suppressWatchUntil = 0;
  private autosaveTimer: number | undefined;
  private autosaveWrite: Promise<void> | undefined;
  private scriptTrust: ProjectScriptTrust | null = null;
  private scriptsAllowed = false;
  private noticeId = 1;
  private docTick: number | null = null;

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getState = (): AppState => this.state;

  set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of [...this.listeners]) l();
  }

  setOptions(patch: Partial<ToolOptions>): void {
    this.set({ options: { ...this.state.options, ...patch } });
  }

  setView(patch: Partial<ViewOptions>): void {
    this.set({ view: { ...this.state.view, ...patch } });
  }

  notify(kind: Notice['kind'], text: string): void {
    const n: Notice = { id: this.noticeId++, kind, text };
    this.set({ notices: [...this.state.notices, n].slice(-4), log: [...this.state.log, { time: Date.now(), kind, text }].slice(-300) });
    window.setTimeout(() => this.set({ notices: this.state.notices.filter((x) => x.id !== n.id) }), kind === 'info' ? 3500 : 7000);
  }

  private busyCount = 0;

  /** Wait until any in-flight guarded or navigation operation finishes. */
  private waitIdle(): Promise<void> {
    if (!this.state.busy && !this.state.navigating) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const off = this.subscribe(() => {
        if (!this.state.busy && !this.state.navigating) {
          off();
          resolve();
        }
      });
    });
  }

  /** Run `fn`, showing a plain-English message instead of crashing if it fails. */
  async guard<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
    this.busyCount++;
    if (this.busyCount === 1) this.set({ busy: true });
    try {
      return await fn();
    } catch (e) {
      const msg = e instanceof UserError ? e.message : `${what} did not work: ${(e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')}`;
      this.notify('error', msg);
      return undefined;
    } finally {
      this.busyCount--;
      if (this.busyCount === 0) this.set({ busy: false });
    }
  }

  // ---- startup ----

  async init(): Promise<void> {
    api().editorClose(async () => {
      while (this.state.busy || this.state.navigating) await this.waitIdle();
      return this.requestCloseProject();
    });
    const info = await api().info();
    const settings = await api().settings.get();
    const recent = await api().recent.list();
    this.set({
      testMode: info.testMode,
      projectsFolder: await api().projectsFolder.get(),
      recent,
      theme: settings.theme === 'light' ? 'light' : 'dark',
      uiStyle: settings.uiStyle === 'studio' ? 'studio' : 'classic',
      hotReload: settings.hotReload === true,
    });
    document.documentElement.dataset.theme = this.state.theme;
    document.documentElement.dataset.ui = this.state.uiStyle;
    applyAccessibility(cleanAccessibility(settings.accessibility));
  }

  setTheme(theme: 'dark' | 'light'): void {
    this.set({ theme });
    document.documentElement.dataset.theme = theme;
    void this.saveSetting('theme', theme);
  }

  setUiStyle(uiStyle: 'classic' | 'studio'): void {
    this.set({ uiStyle });
    document.documentElement.dataset.ui = uiStyle;
    void this.saveSetting('uiStyle', uiStyle);
  }

  async saveSetting(key: string, value: unknown): Promise<void> {
    const cur = await api().settings.get();
    await api().settings.set({ ...cur, [key]: value });
  }

  // ---- projects ----

  async chooseProjectsFolder(): Promise<void> {
    await this.guard('Changing the Projects folder', async () => {
      const dir = await api().projectsFolder.choose();
      if (dir) this.set({ projectsFolder: dir });
    });
  }

  private async navigate(what: string, action: () => Promise<boolean>): Promise<boolean> {
    if (this.state.navigating || this.state.busy) return false;
    this.set({ navigating: true });
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    try {
      return (await this.guard(what, action)) === true;
    } finally {
      this.set({ navigating: false });
    }
  }

  private async createInProjectsFolder(parent: string, name: string, templateId: string): Promise<boolean> {
    await api().projectsFolder.checkDestination(joinPath(parent, safeFolderName(name)));
    return this.openLoaded(await createProject(realFs, parent, name, templateId));
  }

  async newProject(name: string, templateId: string): Promise<boolean> {
    return this.navigate('Creating the project', async () => {
      return this.createInProjectsFolder(await api().projectsFolder.prepare(), name, templateId);
    });
  }

  /** Create a project whose name is not taken yet ("Tutorial Room", "Tutorial Room 2"...). */
  async newProjectUnique(baseName: string, templateId: string): Promise<boolean> {
    return this.navigate('Creating the project', async () => {
      const parent = await api().projectsFolder.prepare();
      let name = baseName;
      for (let i = 2; await realFs.exists(joinPath(parent, safeFolderName(name), 'project.json')); i++) name = `${baseName} ${i}`;
      return this.createInProjectsFolder(parent, name, templateId);
    });
  }

  /** Copy a finished sample game into the Projects folder and open the copy. */
  async openSample(id: string): Promise<boolean> {
    return this.navigate('Opening the sample', async () => {
      const dir = await api().samples.copy(id, await api().projectsFolder.prepare());
      return this.openLoaded(await openProject(realFs, dir));
    });
  }

  async openProjectDialog(): Promise<boolean> {
    return this.navigate('Opening the project', async () => {
      const dir = await api().chooseFolder('Open a Tilewright project folder');
      return dir ? this.openLoaded(await openProject(realFs, dir)) : false;
    });
  }

  async openRecent(dir: string): Promise<boolean> {
    return this.navigate('Opening the project', async () => {
      const allowed = await api().recent.allow(dir);
      return this.openLoaded(await openProject(realFs, allowed));
    });
  }

  async forgetRecent(dir: string): Promise<void> {
    await api().recent.remove(dir);
    this.set({ recent: await api().recent.list() });
  }

  /** Save the project file; the first save of a project made in an older format keeps a copy of the old file, and says so. */
  private async saveProjectFile(dir: string, project: ProjectData): Promise<void> {
    this.suppressWatchUntil = Date.now() + 1000;
    const r = await saveProject(realFs, dir, project);
    if (r.backedUp) this.notify('info', `The project file was upgraded to the newest format. The old one is kept in ${r.backedUp}.`);
  }

  private startProjectWatch(dir: string): void {
    this.stopProjectWatch();
    const projApi = api().project;
    if (!projApi) return;
    this.unsubProjectWatch = projApi.onChanged((ev) => {
      if (this.state.navigating || Date.now() < this.suppressWatchUntil) return;
      if (this.state.project?.dir !== ev.dir) return;
      void this.handleExternalProjectChange(ev.relPath);
    });
    void projApi.watch(dir).catch(() => undefined);
  }

  private stopProjectWatch(): void {
    this.unsubProjectWatch?.();
    this.unsubProjectWatch = null;
    void api().project?.unwatch().catch(() => undefined);
  }

  /** Live hot-reload when Claude, Cursor, or another external tool writes/edits files in the open project folder! */
  private async handleExternalProjectChange(relPath: string): Promise<void> {
    const p = this.state.project;
    if (!p) return;
    const rel = relPath.replace(/\\/g, '/');

    if (rel === 'project.json') {
      try {
        const reloaded = await openProject(realFs, p.dir);
        this.set({ project: reloaded });
      } catch {
        /* ignore partial write */
      }
      return;
    }

    if (rel.startsWith('assets/models/') || rel.startsWith('assets/garments/') || rel.startsWith('assets/mocap/') || rel.startsWith('assets/audio/')) {
      await this.loadMocapAssets();
      this.notify('info', `Live reload: updated ${rel} from disk.`);
      return;
    }

    if (rel.startsWith('prefabs/')) {
      await this.loadPrefabs();
      this.notify('info', `Live reload: updated prefabs (${rel}) from disk.`);
      return;
    }

    if (rel.startsWith('assets/scripts/')) {
      const before = this.compiled;
      await this.guard('Reloading the scripts', () => this.loadScripts());
      if (before !== this.compiled && this.state.project === p) this.notify('info', `Live reload: scripts changed on disk (${rel}).`);
      return;
    }

    if (rel.endsWith('.scene.json') && rel === this.state.scenePath && this.state.mode === 'edit') {
      if (this.doc?.dirty) {
        this.notify('warn', `External edit detected in ${rel}. Save or re-open the scene to avoid overwriting changes.`);
      } else {
        try {
          const fresh = await loadScene(realFs, p.dir, rel);
          if (this.state.navigating || this.state.project !== p || this.state.scenePath !== rel || this.doc?.dirty) return;
          const incoming = EditorDoc.fromScene(fresh, this.prefabs);
          if (this.doc && JSON.stringify(incoming.toScene()) === JSON.stringify(this.doc.toScene())) return;
          this.attachDoc(incoming, rel);
          this.notify('info', `Live reload: updated scene ${rel} from external edit!`);
        } catch {
          /* ignore mid-write invalid JSON */
        }
      }
    }
  }

  private async openLoaded(p: OpenProject): Promise<boolean> {
    const path = p.project.startScene;
    const target = await loadScene(realFs, p.dir, path);
    if (!(await this.confirmDeparture(true))) return false;
    const scene = this.state.project?.dir === p.dir ? await loadScene(realFs, p.dir, path) : target;
    const { studio } = await import('../studio/store');
    const { tutorial } = await import('../tutorial/store');
    tutorial.close();
    this.stopProjectWatch();
    window.clearInterval(this.autosaveTimer);
    window.clearTimeout(this.recompileTimer);
    this.unsubDoc?.();
    this.doc = null;
    this.stop();
    studio.closeSprite();
    this.scriptsAllowed = false;
    this.scriptTrust = new ProjectScriptTrust(() => api().project?.trustScripts(p.dir) ?? Promise.resolve(false));
    if (p.migratedFrom !== undefined) {
      this.notify('warn', `This project was made in an older format (${p.migratedFrom}). Tilewright reads it as the newest, and nothing on disk changes until you save. The first save keeps a copy of the project file as it was, because an older Tilewright cannot open the newer format.`);
    }
    if (p.addedPlugins?.length) {
      this.notify('info', `This project has data that belongs to the ${p.addedPlugins.join(', ')} plugin${p.addedPlugins.length === 1 ? '' : 's'}, which ${p.addedPlugins.length === 1 ? 'was' : 'were'} not on. ${p.addedPlugins.length === 1 ? 'It is' : 'They are'} on now, so that data keeps working as it did; the project file is updated on the next save.`);
    }
    const running = (await api().info().catch(() => null))?.version;
    const tooOld = running ? engineTooOld(p.project, running) : null;
    if (tooOld) this.notify('warn', tooOld);
    useProject(p.project);
    setPlayerRequired(p.project.plugins === undefined);
    await api().recent.add(p.dir, p.project.name);
    this.set({ project: p, workspace: 'world', openScript: null, recent: await api().recent.list() });
    await this.loadPrefabs();
    await this.loadStory();
    await this.loadStructureFiles();
    await this.loadPlaythroughNames();
    await this.loadScripts();
    await this.loadMocapAssets();
    const doc = await this.attachScene(p.dir, path, scene);
    const prefer3D = p.project.renderMode === '3d' || (p.project.renderMode === undefined && (Boolean(doc.env3d?.enabled) || doc.entities.some((e) => e.components[C3D.Mesh3D] || e.components[C3D.Transform3D])));
    this.set({ renderMode: prefer3D ? '3d' : '2d' });
    // a game that has a player needs to keep one; a game with none (a tactics battle, a builder) plays without
    setPlayerRequired(p.project.plugins === undefined || doc.entities.some((e) => e.tags.includes('player')));
    this.set({ screen: 'editor' });
    this.startAutosave();
    this.startProjectWatch(p.dir);
    await studio.loadAssets();
    for (const problem of studio.state.problems) this.notify('warn', problem);
    const thumbFile = joinPath(p.dir, '.tilewright', 'thumbnail.jpg');
    window.clearTimeout(this.initialThumbTimer);
    this.initialThumbTimer = window.setTimeout(() => {
      if (this.state.project?.dir !== p.dir || this.state.screen !== 'editor' || this.doc?.dirty) return;
      void realFs.exists(thumbFile).then((has) => {
        if (!has && this.state.project?.dir === p.dir && !this.doc?.dirty) void this.captureProjectThumbnail();
      });
    }, 900);
    return true;
  }

  async openScene(scenePath: string): Promise<boolean> {
    return this.navigate('Opening the scene', async () => {
      const p = this.state.project;
      if (!p) return false;
      if (scenePath === this.state.scenePath) return true;
      const scene = await loadScene(realFs, p.dir, scenePath);
      if (!(await this.confirmDeparture(false))) return false;
      await this.attachScene(p.dir, scenePath, scene);
      return true;
    });
  }

  private async attachScene(dir: string, path: string, scene: SceneData): Promise<EditorDoc> {
    const recovered = await readAutosave(realFs, dir, path);
    const doc = EditorDoc.fromScene(scene, this.prefabs);
    this.attachDoc(doc, path);
    if (recovered && JSON.stringify(recovered) !== JSON.stringify(scene)) this.set({ recovery: { scene: recovered } });
    return doc;
  }

  /** Replace the open scene with the recovered unsaved work. */
  acceptRecovery(): void {
    const r = this.state.recovery;
    if (!r || !this.state.scenePath) return;
    this.attachDoc(EditorDoc.fromScene(r.scene, this.prefabs), this.state.scenePath);
    if (this.doc) this.doc.dirty = true;
    this.set({ recovery: null, docVersion: this.state.docVersion + 1 });
    this.notify('info', 'Recovered your unsaved changes. Save to keep them.');
  }

  async discardRecovery(): Promise<void> {
    const p = this.state.project;
    if (p && this.state.scenePath) await clearAutosave(realFs, p.dir, this.state.scenePath).catch(() => undefined);
    this.set({ recovery: null });
  }

  /** Give the open scene the project's tiles and autotile rules, and the guard that keeps a locked Walls layer untouched. */
  refreshTileContext(): void {
    const doc = this.doc;
    if (!doc) return;
    const project = this.state.project?.project;
    const tileset = tilesetFromList(project?.tileset ?? []) ?? DEFAULT_TILESET;
    doc.autotile = project && project.autotile.length > 0 ? { tileset, rules: project.autotile } : null;
    let warnedAt = 0;
    doc.cellGuard = (before, after) => {
      if (!this.state.locks.walls || (!isWallTile(tileset, before.tile) && !isWallTile(tileset, after.tile))) return true;
      if (Date.now() - warnedAt > 3000) {
        warnedAt = Date.now();
        this.notify('warn', 'The walls layer is locked, so walls were left as they are. Unlock it in the Layers panel.');
      }
      return false;
    };
  }

  /**
   * Change the project's tiles and autotile rules (new variants, new colours, edited rules). Saved at once, like the
   * rest of the project file. Cells that show a variant that no longer exists go back to its base tile.
   */
  async updateTiles(tileset: TileDefData[], autotile: AutotileRuleData[], opts: { reapply?: boolean } = {}): Promise<boolean> {
    const p = this.state.project;
    if (!p) return false;
    const ok = await this.guard('Saving the tiles', async () => {
      const old = tilesetFromList(p.project.tileset) ?? DEFAULT_TILESET;
      const keep = new Set(tileset.map((t) => t.id));
      const project = { ...p.project, tileset, autotile };
      await this.saveProjectFile(p.dir, project);
      this.set({ project: { ...p, project }, docVersion: this.state.docVersion + 1 });
      const doc = this.doc;
      if (doc) {
        const fix: { x: number; y: number; patch: { tile: number } }[] = [];
        for (let y = 0; y < doc.map.height; y++) {
          for (let x = 0; x < doc.map.width; x++) {
            const t = doc.map.getTile(x, y);
            if (t !== 0 && !keep.has(t)) fix.push({ x, y, patch: { tile: groupOf(old, t) } });
          }
        }
        this.refreshTileContext();
        doc.emit({ type: 'tiles' });
        if (fix.length > 0) doc.paint('Remove autotile variants', fix);
        if (opts.reapply) doc.reapplyAutotile('Apply autotiling');
      }
      return true;
    });
    return ok === true;
  }

  private attachDoc(doc: EditorDoc, scenePath: string): void {
    this.unsubDoc?.();
    this.doc = doc;
    doc.scriptProblems = this.state.scriptProblems;
    this.refreshTileContext();
    this.unsubDoc = doc.subscribe(() => this.bumpDoc());
    this.set({ scenePath, recovery: null, selection: [], selectedRegion: null, mode: 'edit', paused: false, missingAssets: [], docVersion: this.state.docVersion + 1 });
    this.scheduleTextureAudit();
  }

  private textureAuditTimer: number | undefined;
  private textureAuditGeneration = 0;
  private initialThumbTimer: number | undefined;

  private scheduleTextureAudit(): void {
    this.textureAuditGeneration++;
    window.clearTimeout(this.textureAuditTimer);
    this.textureAuditTimer = window.setTimeout(() => {
      void this.auditMaterialTextures();
    }, 60);
  }

  async auditMaterialTextures(): Promise<void> {
    const generation = ++this.textureAuditGeneration;
    const p = this.state.project;
    const doc = this.doc;
    if (!p || !doc) return;
    const paths = collectMaterialTexturePaths(doc.entities);
    if (paths.length === 0) {
      if (this.state.missingAssets.length > 0) this.set({ missingAssets: [] });
      return;
    }
    const missing = await checkMissingTexturePaths(p.dir, paths);
    if (this.state.project?.dir !== p.dir || this.doc !== doc || this.textureAuditGeneration !== generation) return;
    const sorted = [...missing].sort();
    if (sorted.join('\n') !== this.state.missingAssets.join('\n')) {
      this.set({ missingAssets: sorted });
    }
  }

  markAssetMissing(relPath: string): void {
    const trimmed = relPath.trim();
    if (!trimmed) return;
    const norm = normalizeRelativeAssetPath(trimmed);
    const next = new Set(this.state.missingAssets);
    const before = next.size;
    next.add(trimmed);
    if (norm) next.add(norm);
    if (next.size !== before) this.set({ missingAssets: [...next].sort() });
  }

  markAssetFound(relPath: string): void {
    const trimmed = relPath.trim();
    const norm = normalizeRelativeAssetPath(trimmed);
    if (!this.state.missingAssets.length) return;
    const next = this.state.missingAssets.filter((x) => x !== trimmed && x !== norm);
    if (next.length !== this.state.missingAssets.length) this.set({ missingAssets: next });
  }

  async importTextureAsset(): Promise<string | null> {
    const p = this.state.project;
    if (!p) return null;
    const rel = await importTextureFile(p.dir);
    if (!rel) return null;
    await this.loadMocapAssets();
    await this.auditMaterialTextures();
    this.notify('info', `Imported texture: ${rel}`);
    return rel;
  }

  /** Coalesce bursts of document events into one React update per frame. */
  private bumpDoc(): void {
    this.maybeHotReload();
    this.scheduleTextureAudit();
    if (this.docTick !== null) return;
    this.docTick = window.requestAnimationFrame(() => {
      this.docTick = null;
      this.set({ docVersion: this.state.docVersion + 1 });
    });
  }

  async save(): Promise<boolean> {
    const p = this.state.project;
    const doc = this.doc;
    const path = this.state.scenePath;
    if (!p || !doc || !path) return false;
    this.suppressWatchUntil = Date.now() + 1000;
    const ok = await this.guard('Saving', async () => {
      await this.autosaveWrite;
      const snapshot = doc.toScene();
      await saveScene(realFs, p.dir, path, snapshot);
      this.suppressWatchUntil = Date.now() + 1000;
      if (JSON.stringify(snapshot) !== JSON.stringify(doc.toScene())) {
        this.notify('warn', 'More edits arrived while saving. Save again before leaving.');
        return false;
      }
      doc.markSaved();
      this.bumpDoc();
      return true;
    });
    if (ok) {
      this.notify('info', 'Saved.');
      await this.captureProjectThumbnail().catch(() => false);
      window.setTimeout(() => void this.runAnalysis(false), 0); // quick puzzle check after every save
    }
    return ok === true;
  }

  private isProject3D(): boolean {
    const p = this.state.project;
    if (!p) return this.state.renderMode === '3d';
    if (p.project.renderMode === '3d') return true;
    if (p.project.renderMode === '2d') return false;
    return (
      Boolean(this.doc?.env3d?.enabled) ||
      Boolean(this.doc?.entities.some((e) => Boolean(e.components[C3D.Mesh3D] || e.components[C3D.Transform3D])))
    );
  }

  /** Capture a 480x270 JPEG thumbnail of the live viewport into `.tilewright/thumbnail.jpg` for the Home Hub. */
  async captureProjectThumbnail(): Promise<boolean> {
    const p = this.state.project;
    if (!p || this.state.screen !== 'editor' || this.state.workspace !== 'world') return false;
    try {
      let base64: string | null = null;
      if (this.isProject3D() || this.state.renderMode === '3d') {
        const { viewport3DRef } = await import('../viewport/viewport3d');
        base64 = viewport3DRef.current?.captureThumbnail() ?? viewport3DRef.current?.screenshot() ?? null;
      } else {
        const { viewportRef } = await import('./commands');
        base64 = (await viewportRef.current?.screenshot()) ?? null;
      }
      if (!base64) return false;
      const bytes = await new Promise<Uint8Array | null>((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            const tw = 480;
            const th = 270;
            const canvas = document.createElement('canvas');
            canvas.width = tw;
            canvas.height = th;
            const ctx = canvas.getContext('2d');
            if (!ctx || img.width <= 0 || img.height <= 0) return resolve(null);
            const scale = Math.max(tw / img.width, th / img.height);
            const sw = tw / scale;
            const sh = th / scale;
            const sx = (img.width - sw) / 2;
            const sy = (img.height - sh) / 2;
            ctx.fillStyle = '#14161b';
            ctx.fillRect(0, 0, tw, th);
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
            const comma = dataUrl.indexOf(',');
            if (comma < 0) return resolve(null);
            const bin = atob(dataUrl.slice(comma + 1));
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            resolve(out);
          } catch {
            resolve(null);
          }
        };
        img.onerror = () => resolve(null);
        img.src = `data:image/png;base64,${base64}`;
      });
      if (!bytes || bytes.byteLength === 0 || this.state.project?.dir !== p.dir) return false;
      this.suppressWatchUntil = Date.now() + 1000;
      await api().fs.writeBinary(joinPath(p.dir, '.tilewright', 'thumbnail.jpg'), bytes);
      return true;
    } catch {
      return false;
    }
  }

  async newSceneInProject(name: string): Promise<boolean> {
    return this.navigate('Adding the scene', async () => {
      const p = this.state.project;
      if (!p || !(await this.confirmDeparture(false))) return false;
      const path = scenePathFor(name, p.project.scenes);
      // a project that has the pause button as a Quick Action starts every scene with it
      const scene = newScene(name.trim() || 'Scene', 32, 32, 1, compatOf(p.project).pauseAction ? [pauseButtonRow()] : []);
      await saveScene(realFs, p.dir, path, scene);
      const project = { ...p.project, scenes: [...p.project.scenes, path] };
      await this.saveProjectFile(p.dir, project);
      this.set({ project: { ...p, project } });
      await this.attachScene(p.dir, path, scene);
      return true;
    });
  }

  private async confirmDeparture(leavingProject: boolean, onDiscard?: () => void): Promise<boolean> {
    if (!this.state.project) return true;
    await this.autosaveWrite;
    const pendingRecovery = this.state.recovery !== null;
    const scene = !!this.doc?.dirty || pendingRecovery;
    const { studio } = await import('../studio/store');
    const sprite = leavingProject && studio.isDirty();
    const files = [scene && 'Scene edits', sprite && 'Sprite edits', leavingProject && this.pendingWrites.size > 0 && 'Project file edits'];
    return resolveUnsaved(
      files.filter((file): file is string => typeof file === 'string'),
      (detail) => api().project?.unsaved(detail) ?? Promise.resolve('cancel'),
      async () => {
        if (sprite && !(await studio.save())) return false;
        if (leavingProject) await this.flushPendingWrites();
        // never put an older recovery copy over edits made since it was offered
        if (pendingRecovery && !this.doc?.dirty) this.acceptRecovery();
        return !scene || (await this.save());
      },
      async () => {
        onDiscard?.();
        if (scene) await clearAutosave(realFs, this.state.project!.dir, this.state.scenePath!);
        if (leavingProject) {
          for (const key of this.pendingWrites.keys()) this.cancelPendingWrite(key);
          await Promise.allSettled(this.projectWrites.values());
        }
      },
    );
  }

  /** Callers that require a closed project must stop if saving fails or closing is cancelled. */
  async closeProject(): Promise<void> {
    if (!(await this.requestCloseProject())) throw new UserError('The project stayed open.');
  }

  async requestCloseProject(): Promise<boolean> {
    return this.navigate('Closing the project', async () => {
      if (!this.state.project) return true;
      window.clearTimeout(this.initialThumbTimer);
      let discarded = false;
      if (!(await this.confirmDeparture(true, () => { discarded = true; }))) return false;
      if (!discarded) await this.captureProjectThumbnail().catch(() => false);
      const { studio } = await import('../studio/store');
      const { tutorial } = await import('../tutorial/store');
      tutorial.close();
      this.stopProjectWatch();
      window.clearInterval(this.autosaveTimer);
      window.clearTimeout(this.recompileTimer);
      this.unsubDoc?.();
      this.doc = null;
      studio.closeSprite();
      this.scriptTrust = null;
      this.scriptsAllowed = false;
      this.scriptSources = new Map();
      this.helpers = new Map();
      await this.recompileScripts();
      const recent = await api().recent.list().catch(() => this.state.recent);
      this.set({ screen: 'projects', workspace: 'world', project: null, scenePath: null, recovery: null, selection: [], mode: 'edit', recent });
      return true;
    });
  }

  private startAutosave(): void {
    window.clearInterval(this.autosaveTimer);
    this.autosaveTimer = window.setInterval(() => {
      void this.autosaveNow();
    }, 20_000);
  }

  /** Write the open scene to its file now, quietly (no toast, no check), clearing the recovery copy: for taking a copy of the project that is what is on disk. */
  async flushScene(): Promise<void> {
    const p = this.state.project;
    const doc = this.doc;
    if (!p || !doc || !doc.dirty || !this.state.scenePath) return;
    await saveScene(realFs, p.dir, this.state.scenePath, doc.toScene());
    doc.markSaved();
    await clearAutosave(realFs, p.dir, this.state.scenePath).catch(() => undefined);
    this.bumpDoc();
  }

  /** Throw away the recovery copy of the open scene (before the project is put back to an earlier state, so it is not offered as "unsaved work"). */
  async dropAutosave(): Promise<void> {
    const p = this.state.project;
    if (p && this.state.scenePath) await clearAutosave(realFs, p.dir, this.state.scenePath).catch(() => undefined);
  }

  async autosaveNow(): Promise<void> {
    const p = this.state.project;
    const doc = this.doc;
    if (!p || !doc || !doc.dirty || !this.state.scenePath || this.state.navigating || this.state.busy || this.autosaveWrite) return;
    this.autosaveWrite = autosaveScene(realFs, p.dir, this.state.scenePath, doc.toScene()).catch(() => undefined);
    try {
      await this.autosaveWrite;
    } finally {
      this.autosaveWrite = undefined;
    }
  }

  // ---- story: items, dialogues, cutscenes ----

  story = { dialogues: new Map<string, DialogueData>(), cutscenes: new Map<string, CutsceneData>() };
  /** The records of every kind of data the plugins that are on keep (items, minigames...), each saved in the kind's own file. */
  data: Record<string, unknown[]> = {};
  /** The player's other looks (Settings -> Appearance), saved in ssets/skins.json. */
  skins: SkinData[] = [];
  /** The map of places the player can open (Story -> Map), saved in assets/worldmap.json; null when there is none. */
  worldMap: WorldMapData | null = null;
  /** The project's data tables (assets/tables), custom components and behaviours (assets/components, assets/behaviors) and event names (assets/events.json). */
  tables: TableData[] = [];
  components: CustomComponentData[] = [];
  customBehaviors: CustomBehaviorData[] = [];
  eventDefs: EventDef[] = [];
  /** The game's own controls (Project settings -> Controls), saved in assets/input.json. */
  input: ProjectInput = emptyProjectInput();
  /** Structures saved from regions of the world (assets/structures). */
  structures = new Map<string, Structure>();
  /** The copy made by Copy or Cut: it lives only until the project closes. */
  blockClipboard: Structure | null = null;

  async loadStructureFiles(): Promise<void> {
    const p = this.state.project;
    if (!p) {
      this.structures = new Map();
      this.set({ structureNames: [] });
      return;
    }
    const { structures, problems } = await loadStructures(assetFs, p.dir);
    this.structures = new Map(structures.map((s) => [s.name, s]));
    for (const problem of problems) this.notify('warn', problem);
    this.set({ structureNames: [...this.structures.keys()] });
  }

  async addStructure(s: Structure): Promise<boolean> {
    const p = this.state.project;
    if (!p) return false;
    const problem = structureNameProblem(s.name, [...this.structures.keys()]);
    if (problem) {
      this.notify('warn', problem);
      return false;
    }
    const ok = await this.guard('Saving the structure', async () => {
      await saveStructure(assetFs, p.dir, s);
      this.structures = new Map(this.structures).set(s.name, s);
      this.set({ structureNames: [...this.structures.keys()].sort((a, b) => a.localeCompare(b)) });
      return true;
    });
    return ok === true;
  }

  async removeStructure(name: string): Promise<void> {
    const p = this.state.project;
    if (!p) return;
    await this.guard('Deleting the structure', async () => {
      await deleteStructure(assetFs, p.dir, name);
      const next = new Map(this.structures);
      next.delete(name);
      this.structures = next;
      if (this.state.placing?.name === name) this.set({ placing: null });
      this.set({ structureNames: [...next.keys()] });
    });
  }

  /** The theme and arrangement of the game's own screen (Story -> Interface), saved in assets/ui.json. */
  uiLayout: UiLayout = defaultUiLayout();
  /** The interface screens made in the UI designer, saved in assets/screens.json. */
  uiDoc: UiDoc = emptyUiDoc();
  /** Something to start as soon as the next Play begins (the Story panel's "Test" buttons). */
  autoPlay: { action: string; params: Record<string, unknown> } | null = null;
  private pendingWrites = new Map<string, { timer: number; write: () => Promise<void> }>();
  /** Writes that have started but not finished, so a delete can wait for them instead of being undone by them. */
  private projectWrites = new Map<string, Promise<void>>();

  // ---- undo for story edits (items, conversations, cutscenes, skins, minigames, the world map) ----

  private storySnapshot(): StorySnapshot {
    return { data: this.data, dialogues: this.story.dialogues, cutscenes: this.story.cutscenes, skins: this.skins, worldMap: this.worldMap };
  }

  /** Put the story back as it was in a snapshot (the files follow: removed conversations and cutscenes are deleted from disk). */
  private restoreStory(s: StorySnapshot): void {
    const p = this.state.project;
    const goneDialogues = [...this.story.dialogues.keys()].filter((n) => !s.dialogues.has(n));
    const goneCutscenes = [...this.story.cutscenes.keys()].filter((n) => !s.cutscenes.has(n));
    const hadMap = this.worldMap !== null;
    this.story = { dialogues: s.dialogues, cutscenes: s.cutscenes };
    this.data = s.data;
    this.skins = s.skins;
    this.worldMap = s.worldMap;
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    if (!p) return;
    void (async () => {
      for (const n of goneDialogues) await deleteDialogue(assetFs, p.dir, n).catch(() => undefined);
      for (const n of goneCutscenes) await deleteCutscene(assetFs, p.dir, n).catch(() => undefined);
      if (hadMap && !s.worldMap) await assetFs.remove(joinPath(p.dir, 'assets/worldmap.json')).catch(() => undefined);
      await this.flushStory();
    })().catch((e) => this.notify('error', e instanceof UserError ? e.message : `Could not save: ${(e as Error).message}`));
  }

  private lastStory: { cmd: StoryCommand; key: string; at: number } | null = null;
  /** While set, story edits are recorded under this label and never merged (Claude's changes are single steps). */
  private storyStepLabel: string | null = null;

  /** Run a story edit as one named step of the undo history. */
  asStoryStep<T>(label: string, fn: () => T): T {
    this.storyStepLabel = label;
    try {
      return fn();
    } finally {
      this.storyStepLabel = null;
    }
  }

  /**
   * Record the edit just made as an undo step on the open scene's history. Quick edits to the same thing (typing in a
   * field) join the step before them instead of making one step per keystroke.
   */
  private recordStory(label: string, key: string, before: StorySnapshot): void {
    const doc = this.doc;
    if (!doc) return;
    const after = this.storySnapshot();
    const forced = this.storyStepLabel;
    const last = this.lastStory;
    if (!forced && last && last.key === key && Date.now() - last.at < 1200 && doc.history.top === last.cmd) {
      last.cmd.after = after;
      last.at = Date.now();
      return;
    }
    const cmd: StoryCommand = { label: forced ?? label, after, redo: () => this.restoreStory(cmd.after), undo: () => this.restoreStory(before) };
    doc.history.push(cmd);
    doc.emit({ type: 'history' });
    this.lastStory = { cmd, key, at: Date.now() };
  }

  async loadStory(): Promise<void> {
    const p = this.state.project;
    if (!p) {
      this.story = { dialogues: new Map(), cutscenes: new Map() };
      this.data = {};
      this.skins = [];
      this.worldMap = null;
      this.input = emptyProjectInput();
      this.uiLayout = defaultUiLayout();
      this.uiDoc = emptyUiDoc();
      this.tables = [];
      this.components = [];
      this.customBehaviors = [];
      this.eventDefs = [];
      syncCustomBlocks([], []);
      return;
    }
    const [data, dialogues, cutscenes, skins, world] = await Promise.all([loadData(assetFs, p.dir), loadDialogues(assetFs, p.dir), loadCutscenes(assetFs, p.dir), loadSkins(assetFs, p.dir), loadWorldMap(assetFs, p.dir)]);
    const [inputFile, uiFile, uiDocFile, tablesFile, componentsFile, behaviorsFile, eventsFile] = await Promise.all([loadProjectInput(assetFs, p.dir), loadUiLayout(assetFs, p.dir), loadUiDoc(assetFs, p.dir), loadTables(assetFs, p.dir), loadComponents(assetFs, p.dir), loadCustomBehaviors(assetFs, p.dir), loadEventDefs(assetFs, p.dir)]);
    this.tables = tablesFile.items;
    this.components = componentsFile.items;
    this.customBehaviors = behaviorsFile.items;
    this.eventDefs = eventsFile.events;
    for (const problem of syncCustomBlocks(this.components, this.customBehaviors)) this.notify('warn', problem);
    this.input = inputFile.input;
    this.uiLayout = uiFile.layout;
    this.uiDoc = uiDocFile.doc;
    this.worldMap = world.map;
    this.skins = skins.skins;
    this.data = data.data;
    this.story = { dialogues: dialogues.items, cutscenes: cutscenes.items };
    this.set({ storyVersion: this.state.storyVersion + 1 });
    for (const problem of [...data.problems, ...dialogues.problems, ...cutscenes.problems, ...skins.problems, ...world.problems, ...inputFile.problems, ...uiFile.problems, ...uiDocFile.problems, ...tablesFile.problems, ...componentsFile.problems, ...behaviorsFile.problems, ...eventsFile.problems]) this.notify('warn', problem);
  }

  /** Save a project file a moment after the last edit, keeping failed writes available for retry. */
  private persistLater(key: string, write: () => Promise<void>): void {
    this.cancelPendingWrite(key);
    const timer = window.setTimeout(() => {
      void this.runPendingWrite(key).catch((e) => this.notify('error', `Could not save: ${(e as Error).message}`));
    }, 350);
    this.pendingWrites.set(key, { timer, write });
  }

  private cancelPendingWrite(key: string): void {
    window.clearTimeout(this.pendingWrites.get(key)?.timer);
    this.pendingWrites.delete(key);
  }

  private async runPendingWrite(key: string): Promise<void> {
    while (this.projectWrites.has(key)) await this.projectWrites.get(key)?.catch(() => undefined);
    const entry = this.pendingWrites.get(key);
    if (!entry) return;
    window.clearTimeout(entry.timer);
    const done = entry.write();
    this.projectWrites.set(key, done);
    try {
      await done;
      if (this.pendingWrites.get(key) === entry) this.pendingWrites.delete(key);
    } finally {
      if (this.projectWrites.get(key) === done) this.projectWrites.delete(key);
    }
  }

  private async flushPendingWrites(prefix = ''): Promise<void> {
    for (const key of this.pendingWrites.keys()) {
      if (key.startsWith(prefix)) await this.runPendingWrite(key);
    }
  }

  /** Write any story edits that are still waiting (before playing, saving or closing). */
  async flushStory(): Promise<void> {
    for (const key of this.pendingWrites.keys()) {
      if (!key.startsWith('script:')) await this.runPendingWrite(key);
    }
    const p = this.state.project;
    if (!p) return;
    await saveAllData(assetFs, p.dir, this.data);
    if (this.skins.length > 0 || (await assetFs.exists(joinPath(p.dir, 'assets/skins.json')))) await saveSkins(assetFs, p.dir, this.skins);
    if (this.worldMap) await saveWorldMap(assetFs, p.dir, this.worldMap);
    for (const t of this.tables) await saveTable(assetFs, p.dir, t);
    for (const c of this.components) await saveComponent(assetFs, p.dir, c);
    for (const b of this.customBehaviors) await saveCustomBehavior(assetFs, p.dir, b);
    if (this.eventDefs.length > 0 || (await assetFs.exists(joinPath(p.dir, 'assets/events.json')))) await saveEventDefs(assetFs, p.dir, this.eventDefs);
    if (this.input.actions.length > 0 || Object.keys(this.input.overrides).length > 0 || (await assetFs.exists(joinPath(p.dir, 'assets/input.json')))) await saveProjectInput(assetFs, p.dir, this.input);
    if (JSON.stringify(completeLayout(this.uiLayout, hudPieceKinds())) !== JSON.stringify(defaultUiLayout(hudPieceKinds())) || (await assetFs.exists(joinPath(p.dir, 'assets/ui.json')))) await saveUiLayout(assetFs, p.dir, this.uiLayout);
    if (this.uiDoc.screens.length > 0 || this.uiDoc.prefabs.length > 0 || (await assetFs.exists(joinPath(p.dir, 'assets/screens.json')))) await saveUiDoc(assetFs, p.dir, this.uiDoc);
    for (const d of this.story.dialogues.values()) await saveDialogue(assetFs, p.dir, d);
    for (const c of this.story.cutscenes.values()) await saveCutscene(assetFs, p.dir, c);
  }

  /** The records of one kind of data (empty when no plugin that is on keeps it). */
  dataList(kind: string): readonly unknown[] {
    return this.data[kind] ?? [];
  }

  /** What checks may ask about the data of the project: the names of the records of each kind, and of everything that can be carried. */
  dataKnown(): DataKnown {
    return dataKnown(this.data);
  }

  /** What a scene check may ask about the rest of the project. */
  projectKnown(): ProjectKnown {
    return { data: this.dataKnown(), dialogues: new Set(this.story.dialogues.keys()), cutscenes: new Set(this.story.cutscenes.keys()) };
  }

  /** The things that can be given or carried, for a list to choose from: `{ value, label }` for each record of a kind that carries. */
  carriedChoices(): { value: string; label: string }[] {
    return dataKinds()
      .filter((d) => d.carries)
      .flatMap((d) => this.dataList(d.id).map((r) => ({ value: d.keyOf(r), label: String((r as { name?: unknown }).name ?? d.keyOf(r)) })));
  }

  /** Replace the records of one kind (an edit in its Story tab, or a change by the assistant): one undo step, saved a moment later. */
  setData(kind: string, records: unknown[]): void {
    const def = dataKinds().find((d) => d.id === kind);
    if (!def) return;
    const before = this.storySnapshot();
    this.data = { ...this.data, [kind]: records };
    this.recordStory(`Edit the ${def.label.toLowerCase()}`, `data:${kind}`, before);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p) this.persistLater(`data:${kind}`, () => saveData(assetFs, p.dir, def, this.dataList(kind)));
  }

  /** Read the data of the plugins that are on again (after the plugins of the project were changed): what was edited is saved first. */
  async reloadData(): Promise<void> {
    const p = this.state.project;
    if (!p) return;
    const r = await loadData(assetFs, p.dir);
    this.data = r.data;
    for (const problem of r.problems) this.notify('warn', problem);
    this.set({ storyVersion: this.state.storyVersion + 1 });
  }

  // ---- data tables, custom components and behaviours, event names ----

  /** Add or change a table. */
  setTable(t: TableData): void {
    const i = this.tables.findIndex((x) => x.name === t.name);
    this.tables = i >= 0 ? this.tables.map((x, j) => (j === i ? t : x)) : [...this.tables, t].sort((a, b) => a.name.localeCompare(b.name));
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p) this.persistLater(`t:${t.name}`, () => saveTable(assetFs, p.dir, t));
  }

  async removeTable(name: string): Promise<void> {
    this.tables = this.tables.filter((t) => t.name !== name);
    this.cancelPendingWrite(`t:${name}`);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    await this.projectWrites.get(`t:${name}`);
    const p = this.state.project;
    if (p) await deleteTable(assetFs, p.dir, name).catch(() => undefined);
  }

  /** Add or change a custom component; the Inspector offers it at once. */
  setComponent(c: CustomComponentData): void {
    const i = this.components.findIndex((x) => x.name === c.name);
    this.components = i >= 0 ? this.components.map((x, j) => (j === i ? c : x)) : [...this.components, c];
    this.resyncCustom();
    const p = this.state.project;
    if (p) this.persistLater(`c:${c.name}.cmp`, () => saveComponent(assetFs, p.dir, c));
  }

  async removeComponent(name: string): Promise<void> {
    this.components = this.components.filter((c) => c.name !== name);
    this.cancelPendingWrite(`c:${name}.cmp`);
    this.resyncCustom();
    const p = this.state.project;
    if (p) await deleteComponent(assetFs, p.dir, name).catch(() => undefined);
  }

  setCustomBehavior(b: CustomBehaviorData): void {
    const i = this.customBehaviors.findIndex((x) => x.name === b.name);
    this.customBehaviors = i >= 0 ? this.customBehaviors.map((x, j) => (j === i ? b : x)) : [...this.customBehaviors, b];
    this.resyncCustom();
    const p = this.state.project;
    if (p) this.persistLater(`b:${b.name}`, () => saveCustomBehavior(assetFs, p.dir, b));
  }

  async removeCustomBehavior(name: string): Promise<void> {
    this.customBehaviors = this.customBehaviors.filter((b) => b.name !== name);
    this.cancelPendingWrite(`b:${name}`);
    this.resyncCustom();
    const p = this.state.project;
    if (p) await deleteCustomBehavior(assetFs, p.dir, name).catch(() => undefined);
  }

  setEventDefs(events: EventDef[]): void {
    this.eventDefs = events;
    this.set({ storyVersion: this.state.storyVersion + 1 });
    const p = this.state.project;
    if (p) this.persistLater('events', () => saveEventDefs(assetFs, p.dir, this.eventDefs));
  }

  private resyncCustom(): void {
    for (const problem of syncCustomBlocks(this.components, this.customBehaviors)) this.notify('warn', problem);
    this.set({ storyVersion: this.state.storyVersion + 1, docVersion: this.state.docVersion + 1 });
    this.maybeHotReload();
  }

  /** The game's own controls. */
  setProjectInput(input: ProjectInput): void {
    this.input = input;
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p) this.persistLater('input', () => saveProjectInput(assetFs, p.dir, this.input));
  }

  /** The interface screens (the UI designer). Saved a moment after the last edit. */
  setUiDoc(doc: UiDoc): void {
    this.uiDoc = doc;
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p) this.persistLater('screens', () => saveUiDoc(assetFs, p.dir, this.uiDoc));
  }

  /** The look and arrangement of the game's own screen. */
  setUiLayout(layout: UiLayout): void {
    this.uiLayout = layout;
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p) this.persistLater('ui', () => saveUiLayout(assetFs, p.dir, this.uiLayout));
  }

  /** Change the project's name, first scene, tile size or title screen. Saved at once. */
  async updateProjectSettings(patch: Partial<Pick<ProjectData, 'name' | 'startScene' | 'iso' | 'title' | 'plugins' | 'compat' | 'assistantDeny' | 'collisionLayers'>>): Promise<boolean> {
    const p = this.state.project;
    if (!p) return false;
    const ok = await this.guard('Saving the project settings', async () => {
      const project = { ...p.project, ...patch };
      await this.saveProjectFile(p.dir, project);
      if (patch.collisionLayers) setProjectLayers(patch.collisionLayers);
      if (patch.plugins) {
        if (this.pendingWrites.size > 0) await this.flushStory(); // (edits still waiting to be written belong to the plugins that were on)
        setActivePacks(patch.plugins);
        await this.reloadData();
        setPlayerRequired(this.doc?.entities.some((e) => e.tags.includes('player')) ?? false);
      }
      this.set({ project: { ...p, project }, docVersion: this.state.docVersion + 1, storyVersion: this.state.storyVersion + 1 });
      return true;
    });
    return ok === true;
  }

  setSkins(skins: SkinData[]): void {
    const before = this.storySnapshot();
    this.skins = skins;
    this.recordStory('Edit the skins', 'skins', before);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p) this.persistLater('skins', () => saveSkins(assetFs, p.dir, this.skins));
  }

  setWorldMap(map: WorldMapData | null): void {
    const before = this.storySnapshot();
    this.worldMap = map;
    this.recordStory('Edit the world map', 'worldmap', before);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p && map) this.persistLater('worldmap', () => saveWorldMap(assetFs, p.dir, map));
  }

  /** Remove the world map (the game then has none, and the M key opens the travel list). */
  async removeWorldMap(): Promise<void> {
    const p = this.state.project;
    const before = this.storySnapshot();
    this.worldMap = null;
    this.recordStory('Remove the world map', 'worldmap-removed', before);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    if (p) await assetFs.remove(joinPath(p.dir, 'assets/worldmap.json')).catch(() => undefined);
  }

  putDialogue(d: DialogueData): void {
    const before = this.storySnapshot();
    this.story = { ...this.story, dialogues: new Map(this.story.dialogues).set(d.name, d) };
    this.recordStory(before.dialogues.has(d.name) ? `Edit the conversation "${d.name}"` : `Add the conversation "${d.name}"`, `d:${d.name}`, before);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p) this.persistLater(`d:${d.name}`, () => saveDialogue(assetFs, p.dir, d));
  }

  async removeDialogue(name: string): Promise<void> {
    const p = this.state.project;
    const next = new Map(this.story.dialogues);
    next.delete(name);
    const before = this.storySnapshot();
    this.story = { ...this.story, dialogues: next };
    this.recordStory(`Delete the conversation "${name}"`, `d-del:${name}`, before);
    this.cancelPendingWrite(`d:${name}`);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    await this.projectWrites.get(`d:${name}`);
    if (p) await deleteDialogue(assetFs, p.dir, name).catch(() => undefined);
  }

  putCutscene(c: CutsceneData): void {
    const before = this.storySnapshot();
    this.story = { ...this.story, cutscenes: new Map(this.story.cutscenes).set(c.name, c) };
    this.recordStory(before.cutscenes.has(c.name) ? `Edit the cutscene "${c.name}"` : `Add the cutscene "${c.name}"`, `c:${c.name}`, before);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    this.maybeHotReload();
    const p = this.state.project;
    if (p) this.persistLater(`c:${c.name}`, () => saveCutscene(assetFs, p.dir, c));
  }

  async removeCutscene(name: string): Promise<void> {
    const p = this.state.project;
    const next = new Map(this.story.cutscenes);
    next.delete(name);
    const before = this.storySnapshot();
    this.story = { ...this.story, cutscenes: next };
    this.recordStory(`Delete the cutscene "${name}"`, `c-del:${name}`, before);
    this.cancelPendingWrite(`c:${name}`);
    this.set({ storyVersion: this.state.storyVersion + 1 });
    await this.projectWrites.get(`c:${name}`);
    if (p) await deleteCutscene(assetFs, p.dir, name).catch(() => undefined);
  }
  // ---- scripts (code) ----

  private helpers = new Map<string, string>();
  get scriptHelpers(): ReadonlyMap<string, string> {
    return this.scriptsAllowed ? this.helpers : NO_SCRIPTS;
  }
  private compiled?: { trust: ProjectScriptTrust | null; key: string; result: ReturnType<typeof reloadScripts> };
  private scriptSources = new Map<string, string>();

  /** Renderers and exporters only receive sources from a trusted project folder. */
  get scripts(): ReadonlyMap<string, string> {
    return this.scriptsAllowed ? this.scriptSources : NO_SCRIPTS;
  }

  /** Source is readable and editable even if the user declined to execute scripts. */
  scriptSource(name: string): string | undefined {
    return this.scriptSources.get(name);
  }

  /** Where the game is stopped at a breakpoint: the script object and the game, for the watch window. */
  hitContext: BreakHit | null = null;
  private recompileTimer: number | undefined;
  private scriptLoadGeneration = 0;
  private scriptLoad: Promise<void> = Promise.resolve();

  /**
   * Read the project's scripts from disk and register them. The file watcher can start a second load while one is still
   * reading: the overtaken call resolves with the newer one, so whoever waits for it does find the scripts there.
   */
  loadScripts(): Promise<void> {
    const generation = ++this.scriptLoadGeneration;
    this.scriptLoad = this.readScripts(generation);
    return this.scriptLoad;
  }

  private async readScripts(generation: number): Promise<void> {
    const p = this.state.project;
    const trust = this.scriptTrust;
    const isCurrent = () => this.scriptLoadGeneration === generation && this.state.project === p && this.scriptTrust === trust;
    /** The newer load, if there is one (a project that was left has none to wait for). */
    const newer = () => (this.scriptLoadGeneration === generation ? undefined : this.scriptLoad);
    if (!p) {
      this.scriptSources = new Map();
      this.helpers = new Map();
      return;
    }
    const { scripts, helpers, problems } = await loadScriptFiles(assetFs, p.dir);
    if (!isCurrent()) return newer();
    // The first localStorage read after a crash can stall, so breakpoints live in settings.
    const saved = ((await api().settings.get()).breakpoints ?? {}) as Record<string, Record<string, number[]>>;
    if (!isCurrent()) return newer();
    for (const [name, source] of this.scriptSources) {
      if (this.pendingWrites.has(`script:${name}`)) scripts.set(name, source);
    }
    this.scriptSources = scripts;
    this.helpers = helpers;
    for (const problem of problems) this.notify('warn', problem);
    this.set({ breakpoints: saved[p.dir] ?? {} });
    await this.recompileScripts();
    return newer();
  }

  /** Compile every script and register it as a behaviour (the running game picks up the new code at once). */
  async recompileScripts(): Promise<void> {
    const trust = this.scriptTrust;
    const hasScripts = this.scriptSources.size > 0;
    const allowed = await trust?.allowsScripts(hasScripts);
    if (this.scriptTrust !== trust) return;
    this.scriptsAllowed = allowed === true;
    this.set({ scriptsRestricted: hasScripts && !this.scriptsAllowed });
    // The save timer and the file watcher can both see the same revision. Share even an in-flight load.
    const entries = (files: ReadonlyMap<string, string>) => [...files]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, source]) => [name, source.replace(/\n$/, '')]);
    const key = JSON.stringify([entries(this.scripts), entries(this.scriptHelpers), this.state.breakpoints]);
    const sameProject = this.compiled?.trust === trust;
    if (sameProject && this.compiled?.key === key) {
      await this.compiled.result;
      return;
    }
    const result = reloadScripts(this.scripts, this.state.breakpoints, {
      log: (kind, text) => this.logLine(kind === 'log' ? 'info' : kind === 'warn' ? 'warn' : 'error', text),
      onBreak: (hit) => {
        this.hitContext = hit;
        this.set({ paused: true, debugHit: { script: hit.script, line: hit.line } });
      },
    }, this.scriptHelpers, sameProject);
    this.compiled = { trust, key, result };
    const r = await result;
    if (this.compiled.result !== result || this.scriptTrust !== trust) return;
    if (this.doc) this.doc.scriptProblems = r.problems;
    this.set({ scriptProblems: r.problems, scriptVersion: this.state.scriptVersion + 1, docVersion: this.state.docVersion + 1 });
    for (const [script, lines] of Object.entries(r.unplaced)) this.logLine('warn', `Breakpoint${lines.length === 1 ? '' : 's'} on line${lines.length === 1 ? '' : 's'} ${lines.join(', ')} of "${script}" could not be placed: a breakpoint must be on the first line of a statement.`);
  }

  /** Export uses checked project sources, without debugger instrumentation or another module evaluation. */
  async scriptsForExport() {
    for (;;) {
      const load = this.scriptLoad;
      // The caller that started a failed load reports it.
      await load.catch(() => undefined);
      if (load !== this.scriptLoad) continue;
      const sources = this.scriptSources;
      const helpers = this.helpers;
      const breakpoints = this.state.breakpoints;
      const project = this.state.project;
      const trust = this.scriptTrust;
      const isCurrent = () => load === this.scriptLoad && sources === this.scriptSources && helpers === this.helpers
        && breakpoints === this.state.breakpoints && project === this.state.project && trust === this.scriptTrust;
      await this.recompileScripts();
      const compiled = this.compiled;
      const checked = await compiled?.result;
      if (!isCurrent() || compiled !== this.compiled) continue;
      if (checked && !checked.problems.length && Object.values(breakpoints).some((lines) => lines.length)) {
        const { compileProject } = await import('../code/compile-project');
        if (!isCurrent() || compiled !== this.compiled) continue;
        return { ...compileProject(this.scripts, this.scriptHelpers), scriptIds: checked.scriptIds };
      }
      return checked;
    }
  }

  /** A line in the Console without a pop-up (script output). */
  logLine(kind: Notice['kind'], text: string): void {
    this.set({ log: [...this.state.log, { time: Date.now(), kind, text }].slice(-300) });
  }

  putScript(name: string, source: string): void {
    this.scriptSources = new Map(this.scriptSources).set(name, source);
    this.set({ scriptVersion: this.state.scriptVersion + 1 });
    const p = this.state.project;
    if (p) this.persistLater(`script:${name}`, () => saveScriptFile(assetFs, p.dir, name, source));
    window.clearTimeout(this.recompileTimer);
    this.recompileTimer = window.setTimeout(() => void this.guard('Compiling the scripts', () => this.recompileScripts()), 500);
  }

  async trustProjectScripts(): Promise<void> {
    await this.guard('Trusting project scripts', async () => {
      if (await this.scriptTrust?.askAgain()) await this.recompileScripts();
    });
  }

  allowScriptExecution(): boolean {
    if (this.state.navigating) return false;
    if (!this.scriptSources.size || this.scriptsAllowed) return true;
    this.notify('warn', 'Trust this project folder to run its scripts. Use “Trust project scripts” in Commands.');
    return false;
  }

  async newScript(name: string, source: string): Promise<boolean> {
    const problem = storyNameProblem(name, [...this.scriptSources.keys()], 'script');
    if (problem) {
      this.notify('warn', problem);
      return false;
    }
    const p = this.state.project;
    if (!p) return false;
    this.scriptSources = new Map(this.scriptSources).set(name.trim(), source);
    await saveScriptFile(assetFs, p.dir, name.trim(), source);
    this.set({ scriptVersion: this.state.scriptVersion + 1 });
    await this.recompileScripts();
    return true;
  }

  async removeScript(name: string): Promise<void> {
    const p = this.state.project;
    const next = new Map(this.scriptSources);
    next.delete(name);
    this.scriptSources = next;
    this.cancelPendingWrite(`script:${name}`);
    await this.projectWrites.get(`script:${name}`)?.catch(() => undefined);
    if (p) await deleteScriptFile(assetFs, p.dir, name).catch(() => undefined);
    const bps = { ...this.state.breakpoints };
    delete bps[name];
    this.set({ breakpoints: bps });
    await this.recompileScripts();
  }

  /** Write script edits that are still waiting (before playing or closing). */
  async flushScripts(): Promise<void> {
    await this.flushPendingWrites('script:');
  }

  toggleBreakpoint(script: string, line: number): void {
    const cur = this.state.breakpoints[script] ?? [];
    const next = cur.includes(line) ? cur.filter((l) => l !== line) : [...cur, line].sort((a, b) => a - b);
    const breakpoints = { ...this.state.breakpoints, [script]: next };
    this.set({ breakpoints });
    const dir = this.state.project?.dir;
    if (dir) {
      void api()
        .settings.get()
        .then((cur) => api().settings.set({ ...cur, breakpoints: { ...((cur.breakpoints as Record<string, unknown> | undefined) ?? {}), [dir]: breakpoints } }))
        .catch(() => undefined); // breakpoints just will not be remembered
    }
    window.clearTimeout(this.recompileTimer);
    this.recompileTimer = window.setTimeout(() => void this.guard('Compiling the scripts', () => this.recompileScripts()), 150);
  }

  /** Turn the open scene's event sheet into a script file and open it. Returns the script's name. */
  async convertEventsToScript(): Promise<string | null> {
    const doc = this.doc;
    if (!doc) return null;
    if (doc.events.length === 0) {
      this.notify('warn', 'The event sheet has no rows to convert.');
      return null;
    }
    let name = 'Event sheet';
    for (let i = 2; this.scriptSources.has(name); i++) name = `Event sheet ${i}`;
    const names = { entity: (id: string): string | undefined => doc.getEntity(id)?.name };
    if (!(await this.newScript(name, eventsToScript(doc.events, names, name)))) return null;
    this.set({ openScript: name });
    this.notify('info', `Made the script "${name}". Attach it to an object (Behaviours -> Add) and delete the event rows to run the code instead.`);
    return name;
  }
  // ---- checking and the playbot ----

  /** Set for the next Play: record the buttons pressed and save them as a playthrough when it stops. */
  recordNext = false;

  async saveRecording(rec: InputRecording, scenePath: string, endNear: string | null): Promise<void> {
    const p = this.state.project;
    if (!p) return;
    const name = nextPlaythroughName(this.state.playthroughs);
    try {
      await savePlaythrough(assetFs, p.dir, newPlaythrough(name, scenePath, rec, 1, endNear ? { near: endNear, within: 2 } : {}));
      await this.loadPlaythroughNames();
      this.notify('info', `Saved the playthrough "${name}"${endNear ? ' (it must end near the goal)' : ''}. Replay it from the Playbot panel.`);
    } catch (e) {
      this.notify('error', e instanceof Error ? e.message : 'The playthrough could not be saved.');
    }
  }

  /** What a headless game is made from, for tools that start several games (the puzzle solver). */
  headlessSetup(): GameSetup | null {
    const scene = this.doc?.toScene();
    if (!scene) return null;
    return { scene, scenePath: this.state.scenePath ?? '', prefabs: this.prefabs, data: this.data, dialogues: this.story.dialogues, cutscenes: this.story.cutscenes, tables: this.tables };
  }

  /** The game, headless, from the open scene as it is now (unsaved edits included). */
  newHeadlessGame(over?: { scenes: Map<string, SceneData>; start: string }): Game | null {
    const doc = this.doc;
    const scene = over ? over.scenes.get(over.start) : doc?.toScene();
    if (!scene) return null;
    return new Game({
      scene,
      scenePath: over ? over.start : (this.state.scenePath ?? ''),
      ...(over ? { scenes: over.scenes } : {}),
      prefabs: this.prefabs,
      data: this.data,
      dialogues: this.story.dialogues,
      cutscenes: this.story.cutscenes,
      tables: this.tables,
    });
  }

  /** Every scene of the project (the open one with its unsaved edits), for games that travel between scenes. */
  async loadAllScenes(): Promise<Map<string, SceneData>> {
    const p = this.state.project;
    const out = new Map<string, SceneData>();
    if (!p) return out;
    for (const path of p.project.scenes) out.set(path, path === this.state.scenePath && this.doc ? this.doc.toScene() : await loadScene(realFs, p.dir, path));
    return out;
  }

  async runPlaythrough(name: string): Promise<void> {
    const p = this.state.project;
    if (!p) return;
    try {
      const pt = await loadPlaythrough(assetFs, p.dir, name);
      const scenes = await this.loadAllScenes();
      const game = this.newHeadlessGame({ scenes, start: scenes.has(pt.scene) ? pt.scene : (this.state.scenePath ?? p.project.startScene) });
      if (!game) return;
      const r = replayPlaythrough(game, pt);
      this.botSay(r.ok ? 'info' : 'warn', r.ok ? `Playthrough "${name}" still works: it ends as expected after ${r.seconds.toFixed(1)}s.` : `Playthrough "${name}" no longer works: ${r.problems.join(' ')}`);
    } catch (e) {
      this.botSay('error', e instanceof Error ? e.message : 'The playthrough could not be run.');
    }
  }

  async removePlaythrough(name: string): Promise<void> {
    const p = this.state.project;
    if (!p) return;
    await deletePlaythrough(assetFs, p.dir, name).catch(() => undefined);
    await this.loadPlaythroughNames();
  }

  /** Puzzle analysis (bypasses, unreachable goals, useless gates, and with `deep` crate puzzles) of the open scene. */
  runAnalysis(deep = false): LevelIssue[] {
    const doc = this.doc;
    if (!doc) return [];
    const scene = doc.toScene();
    const issues = usesGridPaths(scene, this.state.project?.project.renderMode) ? [...analyseLevel(scene, this.prefabs), ...(deep ? analysePushPuzzles(scene, this.prefabs) : [])] : [];
    this.set({ analysis: { issues, version: this.state.docVersion, deep } });
    return issues;
  }

  /** Check every scene, dialogue and cutscene in the project (what Export will insist on). */
  async checkWholeProject(exportInput?: { scriptIds: ReadonlySet<string>; scenes?: ReadonlyMap<string, string> }): Promise<ProjectProblem[]> {
    const p = this.state.project;
    if (!p) return [];
    await this.flushStory().catch(() => undefined);
    const { studio } = await import('../studio/store');
    await studio.flushMixer().catch(() => undefined);
    const scenes = exportInput?.scenes;
    const fs: ProjectFs = scenes ? { ...realFs, read: (file) => Promise.resolve(scenes.get(file) ?? realFs.read(file)) } : realFs;
    const problems = await checkProject(fs, p.dir, p.project, this.prefabs, this.story, new Set(studio.assets.keys()), new Set(studio.sounds.map((s) => s.name)), (await loadLanguages(assetFs, p.dir)).languages, this.skins, this.data, studio.mixer, this.worldMap, { input: this.input, layout: this.uiLayout, tables: this.tables, scriptIds: exportInput?.scriptIds });
    this.set({ projectCheck: { problems, at: Date.now() } });
    return problems;
  }

  setRuntimeError(report: CrashReport | null): void {
    this.set({ runtimeError: report });
  }

  async loadPlaythroughNames(): Promise<void> {
    const p = this.state.project;
    this.set({ playthroughs: p ? await listPlaythroughs(assetFs, p.dir) : [] });
  }

  botSay(kind: 'info' | 'warn' | 'error', text: string): void {
    this.set({ botLog: [{ kind, text, time: Date.now() }, ...this.state.botLog].slice(0, 30) });
  }
  // ---- prefabs ----

  async loadPrefabs(): Promise<void> {
    const p = this.state.project;
    if (!p) {
      this.prefabs = new Map();
      this.set({ prefabNames: [] });
      return;
    }
    const { prefabs, problems } = await loadAllPrefabs(assetFs, p.dir);
    this.prefabs = prefabs;
    this.set({ prefabNames: [...prefabs.keys()] });
    for (const problem of problems) this.notify('warn', problem);
  }

  private setPrefabs(next: Map<string, PrefabData>): void {
    this.prefabs = next;
    if (this.doc) this.doc.setPrefabs(next);
    this.set({ prefabNames: [...next.keys()].sort((a, b) => a.localeCompare(b)), docVersion: this.state.docVersion + 1 });
  }

  /** Turn an object in the scene into a prefab (it becomes the first instance). */
  async createPrefab(entityId: string, name: string): Promise<boolean> {
    const p = this.state.project;
    const doc = this.doc;
    const e = doc?.getEntity(entityId);
    if (!p || !doc || !e) return false;
    const problem = prefabNameProblem(name, this.state.prefabNames);
    if (problem) {
      this.notify('warn', problem);
      return false;
    }
    const prefab = extractPrefab(e, name.trim(), doc.entities);
    this.suppressWatchUntil = Date.now() + 1000;
    const ok = await this.guard('Making the prefab', async () => {
      await savePrefab(assetFs, p.dir, prefab);
      return true;
    });
    if (!ok) return false;
    this.setPrefabs(new Map(this.prefabs).set(prefab.name, prefab));
    doc.updateEntities([entityId], `Make prefab "${prefab.name}"`, (x) => {
      x.prefab = prefab.name;
    });
    this.notify('info', `Made the prefab "${prefab.name}". Objects made from it follow it, except for settings you change on them.`);
    return true;
  }

  /** Copy this instance's settings back into its prefab, so every instance (that has not overridden them) follows. */
  async applyToPrefab(entityId: string): Promise<void> {
    const p = this.state.project;
    const e = this.doc?.getEntity(entityId);
    const old = e?.prefab ? this.prefabs.get(e.prefab) : undefined;
    if (!p || !e || !old) return;
    const fresh = extractPrefab(e, old.name, this.doc?.entities);
    const next: PrefabData = { ...old, root: { ...old.root, components: fresh.root.components, tags: fresh.root.tags, children: fresh.root.children } };
    this.suppressWatchUntil = Date.now() + 1000;
    await this.guard('Updating the prefab', async () => {
      await savePrefab(assetFs, p.dir, next);
      this.setPrefabs(new Map(this.prefabs).set(next.name, next));
    });
    this.notify('info', `Updated the prefab "${next.name}" from this object.`);
  }

  revertInstance(entityId: string): void {
    const doc = this.doc;
    const e = doc?.getEntity(entityId);
    if (!doc || !e?.prefab) return;
    const t = e.components.transform as Record<string, unknown> | undefined;
    const base = resolveInstance({ id: e.id, name: e.name, tags: [], prefab: e.prefab, components: t ? { transform: { x: t.x, y: t.y, h: t.h } } : {} }, this.prefabs);
    if (!base) return;
    doc.updateEntities([entityId], 'Revert to prefab', (x) => {
      x.components = base.components;
      x.tags = base.tags;
    });
  }

  unlinkInstance(entityId: string): void {
    this.doc?.updateEntities([entityId], 'Unlink from prefab', (x) => {
      delete x.prefab;
    });
  }

  async removePrefab(name: string): Promise<void> {
    const p = this.state.project;
    if (!p) return;
    await this.guard('Deleting the prefab', async () => {
      await deletePrefab(assetFs, p.dir, name);
      const next = new Map(this.prefabs);
      next.delete(name);
      this.setPrefabs(next);
    });
  }
  // ---- selection and clipboard ----

  select(ids: string[]): void {
    this.set({ selection: ids, selectedRegion: null });
  }

  focusOn(x: number, y: number): void {
    this.focusRequest = { x, y, token: (this.focusRequest?.token ?? 0) + 1 };
    this.set({ docVersion: this.state.docVersion + 1 });
  }

  // ---- play ----

  play(from?: { x: number; y: number }): void {
    if (!this.doc) return;
    this.playFrom = from ?? null;
    this.set({ mode: 'play', paused: false });
  }

  stop(): void {
    this.hitContext = null;
    this.set({ mode: 'edit', paused: false, debugHit: null, logicHit: null });
  }

  togglePause(): void {
    if (this.state.mode === 'play') {
      this.hitContext = null;
      this.set({ paused: !this.state.paused, debugHit: null, logicHit: null });
    }
  }

  /** Start the game in a window of its own, beside the editor (saves the open scene first). */
  async runInWindow(): Promise<void> {
    if (!this.allowScriptExecution()) return;
    await this.guard('Starting the game window', async () => {
      const { runInWindow } = await import('../export/export');
      const problem = await runInWindow();
      if (problem) this.notify('error', problem);
      else this.notify('info', 'The game is running in its own window. Press this button again to restart it with your latest edits.');
    });
  }

  /** Turn the running game into one that has the edits made since it started (objects go back to their start; the player, items, flags and health stay). */
  requestHotReload(): void {
    if (this.state.mode !== 'play') return;
    this.hotToken++;
    this.set({ docVersion: this.state.docVersion });
  }

  setHotReload(on: boolean): void {
    this.set({ hotReload: on });
    void this.saveSetting('hotReload', on);
  }

  /** With 'Reload as I edit' on, an edit made while playing reloads the game a moment after the last change. */
  private maybeHotReload(): void {
    if (this.state.mode !== 'play' || !this.state.hotReload) return;
    window.clearTimeout(this.hotTimer);
    this.hotTimer = window.setTimeout(() => this.requestHotReload(), 450);
  }

  step(): void {
    if (this.state.mode !== 'play') return;
    this.stepToken++;
    this.set({ paused: true, logicHit: null, docVersion: this.state.docVersion });
  }

  // ---- 3D & AI Mocap ----

  setRenderMode(renderMode: RenderMode): void {
    this.set({ renderMode });
  }

  setGizmoMode(gizmoMode: GizmoMode): void {
    this.set({ gizmoMode });
  }

  setGizmoSpace(gizmoSpace: 'world' | 'local'): void {
    this.set({ gizmoSpace });
  }

  setTerrainBrush(patch: Partial<{ radius: number; strength: number }>): void {
    const cur = this.state.terrainBrush;
    const radius = Math.max(0.5, Math.min(20, patch.radius ?? cur.radius));
    const strength = Math.max(0.05, Math.min(2, patch.strength ?? cur.strength));
    this.set({ terrainBrush: { radius, strength } });
  }

  async loadMocapAssets(): Promise<void> {
    const p = this.state.project;
    if (!p) return;
    const expectedDir = p.dir;
    mocapHub.setAudioResolver((relPath) => resolveProjectAudioUrl(expectedDir, relPath));
    const [clips, models, audio, garments, textures] = await Promise.all([
      loadMocapClipFiles(expectedDir),
      listModels3D(expectedDir),
      listAudioAssets(expectedDir),
      listGarments(expectedDir),
      listProjectTextures(expectedDir),
    ]);
    if (this.state.project?.dir !== expectedDir) return;
    mocapHub.setClips(clips);
    this.set({ mocapClips: mocapHub.listClipNames(), models3d: models, audioAssets: audio, garments, textureAssets: textures });
    void this.auditMaterialTextures();
  }

  async saveMocapAudio(clipName: string, blob: Blob): Promise<string | null> {
    const p = this.state.project;
    if (!p) return URL.createObjectURL(blob);
    const rel = await saveMocapAudioBlob(p.dir, clipName, blob);
    await this.loadMocapAssets();
    return rel;
  }

  async importVoiceAudio(): Promise<string | null> {
    const p = this.state.project;
    if (!p) return null;
    const rel = await importVoiceAudioFile(p.dir);
    if (!rel) return null;
    await this.loadMocapAssets();
    this.notify('info', `Imported voice audio: ${rel}`);
    return rel;
  }

  async saveMocapClip(
    clip: MocapClip,
    opts?: { expectedProjectDir?: string; signal?: AbortSignal },
  ): Promise<MocapClip | null> {
    if (opts?.signal?.aborted) return null;
    const p = this.state.project;
    if (opts?.expectedProjectDir !== undefined) {
      if (!p || p.dir !== opts.expectedProjectDir || this.state.navigating) return null;
    }
    if (!p) {
      mocapHub.registerClip(clip);
      this.set({ mocapClips: mocapHub.listClipNames() });
      return clip;
    }
    const targetDir = p.dir;
    const saved = await saveMocapClipFile(targetDir, clip);
    if (opts?.signal?.aborted || this.state.project?.dir !== targetDir || this.state.navigating) return saved;
    mocapHub.registerClip(saved);
    this.set({ mocapClips: mocapHub.listClipNames() });
    this.notify('info', `Saved AI mocap clip "${saved.name}" (${saved.frames.length} frames, ${saved.duration.toFixed(1)}s).`);
    return saved;
  }

  async deleteMocapClip(name: string, opts?: { expectedProjectDir?: string }): Promise<void> {
    const p = this.state.project;
    if (opts?.expectedProjectDir !== undefined) {
      if (!p || p.dir !== opts.expectedProjectDir || this.state.navigating) {
        throw new Error('The open project changed; clip deletion was aborted.');
      }
    }
    if (p) {
      const targetDir = p.dir;
      await deleteMocapClipFile(targetDir, name);
      if (this.state.project?.dir !== targetDir) return;
    }
    await this.loadMocapAssets();
  }

  async importModel3D(): Promise<string | null> {
    const p = this.state.project;
    if (!p) return null;
    const rel = await importModel3DFile(p.dir);
    if (!rel) return null;
    await this.loadMocapAssets();
    this.notify('info', `Imported 3D model: ${rel}`);
    return rel;
  }

  /** Download a .glb / .gltf / .vrm 3D model directly from an online HTTPS URL (ReadyPlayerMe, Meshy, Tripo3D, Poly Pizza, GitHub...). */
  async importModel3DFromUrl(url: string, opts?: { spawnInScene?: boolean; attachMocap?: boolean; name?: string }): Promise<string | null> {
    const p = this.state.project;
    if (!p) {
      this.notify('warn', 'Open or create a project first to save imported 3D models.');
      return null;
    }
    const rel = await importModel3DFromUrlFile(p.dir, url);
    await this.loadMocapAssets();
    this.notify('info', `Downloaded 3D model into project: ${rel}`);
    if (opts?.spawnInScene !== false && this.doc) {
      this.setRenderMode('3d');
      const created = this.add3DNode('gltf', { modelAsset: rel, name: opts?.name });
      if (created && opts?.attachMocap) {
        this.attachMocapToSelection({ source: 'live' });
      }
    }
    return rel;
  }

  /** Place a reusable Prefab (including all of its child 3D Scene Tree nodes!) directly into the 3D scene. */
  placePrefab3D(prefabName: string, opts?: { parent?: string; x?: number; y?: number; z?: number }): EntityData | null {
    const doc = this.doc;
    const prefab = this.prefabs.get(prefabName);
    if (!doc || !prefab) return null;

    const x = opts?.x ?? Math.round((doc.map.width / 2 + (Math.random() - 0.5) * 2) * 2) / 2;
    const z = opts?.z ?? Math.round((doc.map.height / 2 + (Math.random() - 0.5) * 2) * 2) / 2;
    const y = opts?.y ?? 0;

    const seed: EntityData = {
      id: '__seed__',
      name: prefab.name,
      tags: [],
      prefab: prefab.name,
      components: {
        transform: { x, y: z, h: y / LEVEL_HEIGHT_3D, facing: 2 },
        [C3D.Transform3D]: makeTransform3D({ x, y, z, ...(opts?.parent ? { parent: opts.parent } : {}) }),
      },
    };
    const expanded = expandEntities([seed], this.prefabs).entities;
    if (expanded.length === 0) return null;

    // Assign fresh scene IDs while preserving parent & boneSocket links between the root and its expanded children
    const idMap = new Map<string, string>();
    for (const item of expanded) idMap.set(item.id, doc.newId('e'));

    const ready: EntityData[] = expanded.map((item, idx) => {
      const copy = structuredClone(item);
      copy.id = idMap.get(item.id)!;
      if (idx === 0) {
        copy.prefab = prefab.name;
      } else {
        const t3 = copy.components[C3D.Transform3D] as { parent?: string } | undefined;
        if (t3?.parent && idMap.has(t3.parent)) t3.parent = idMap.get(t3.parent);
        const sock = copy.components[C3D.BoneSocket3D] as { targetEntity?: string } | undefined;
        if (sock?.targetEntity && idMap.has(sock.targetEntity)) sock.targetEntity = idMap.get(sock.targetEntity);
      }
      return copy;
    });

    doc.run({
      label: `Place prefab "${prefab.name}"`,
      redo: () => {
        doc.entities.push(...structuredClone(ready));
        doc.emit({ type: 'entities' });
      },
      undo: () => {
        const ids = new Set(ready.map((r) => r.id));
        doc.entities = doc.entities.filter((e) => !ids.has(e.id));
        doc.emit({ type: 'entities' });
      },
    });
    const rootEnt = doc.getEntity(ready[0]!.id) ?? null;
    if (rootEnt) this.select([rootEnt.id]);
    return rootEnt;
  }

  /** Drag-and-drop import for local .glb / .gltf / .vrm / .fbx / .obj / .stl / .ply files dropped straight onto Tilewright 3D. */
  async importDroppedModel3D(file: File, opts?: { spawnInScene?: boolean; attachMocap?: boolean }): Promise<string | null> {
    const p = this.state.project;
    if (!p) {
      this.notify('warn', 'Open or create a project first to drop 3D models.');
      return null;
    }
    if (!/\.(glb|gltf|vrm|fbx|obj|stl|ply)$/i.test(file.name)) {
      this.notify('warn', `Unsupported 3D file "${file.name}". Drop a .glb, .gltf, .vrm, .fbx, .obj, .stl, or .ply file.`);
      return null;
    }
    this.suppressWatchUntil = Date.now() + 1000;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const rel = await saveModel3DBytes(p.dir, file.name, bytes);
    await this.loadMocapAssets();
    this.notify('info', `Imported 3D model: ${file.name}`);
    if (opts?.spawnInScene !== false && this.doc) {
      this.setRenderMode('3d');
      const created = this.add3DNode('gltf', { modelAsset: rel, name: file.name.replace(/\.(glb|gltf|vrm|fbx|obj|stl|ply)$/i, '') });
      if (created && opts?.attachMocap) {
        this.attachMocapToSelection({ source: 'live' });
      }
    }
    return rel;
  }

  /**
   * "Put Myself in the Game": saves a captured webcam face portrait + auto-sampled skin/hair/shirt colors
   * and applies them to the selected 3D character (or spawns a brand-new AI Mocap Hero with your face!).
   */
  async applyWebcamSelfAvatar(params: {
    facePngDataUrl: string;
    skinColor: number;
    hairColor: number;
    shirtColor: number;
    name?: string;
  }): Promise<void> {
    const p = this.state.project;
    let faceRef = params.facePngDataUrl;
    if (p) {
      faceRef = await saveAvatarFacePhoto(p.dir, params.name || 'my-face', params.facePngDataUrl);
    }
    const doc = this.doc;
    if (!doc) return;
    let targetId = this.state.selection[0];
    if (!targetId) {
      const player = doc.entities.find((e) => e.tags.includes('player'));
      targetId = player?.id ?? this.add3DNode('humanoid', { name: params.name || 'Me (AI Mocap)', mocap: true })?.id;
    }
    if (!targetId) return;
    doc.updateEntities([targetId], 'Put myself in the game', (e) => {
      const prev = (e.components[C3D.Mesh3D] as Record<string, unknown> | undefined) ?? {};
      const prevHum = (prev.humanoid as Record<string, unknown> | undefined) ?? {};
      e.components[C3D.Mesh3D] = makeMesh3D({
        shape: 'humanoid',
        humanoid: makeHumanoidAppearance({
          ...(prevHum as Partial<ReturnType<typeof makeHumanoidAppearance>>),
          skinColor: params.skinColor,
          hairColor: params.hairColor,
          shirtColor: params.shirtColor,
          faceTexture: faceRef,
        }),
      });
    });
    this.attachMocapToSelection({ source: 'live' });
    this.notify('info', 'Put your face & colors onto your 3D character with live AI tracking!');
  }

  /** Import a transparent PNG image into assets/avatars/ for 2D-to-3D Auto-Rigging. */
  async importPngForSpriteRig(): Promise<string | null> {
    const p = this.state.project;
    if (!p) return null;
    const picked = await api().importFile('Import Transparent 2D Character (.png, .webp)', ['png', 'webp']);
    if (!picked) return null;
    this.suppressWatchUntil = Date.now() + 1000;
    const safeName = picked.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'sprite.png';
    const dest = joinPath(p.dir, 'assets', 'avatars', safeName);
    await api().fs.writeBinary(dest, picked.bytes);
    return `assets/avatars/${safeName}`;
  }

  /** Export a `spriteRig` 2D-to-3D character as a standard rigged `.glb` model inside `assets/models/`! */
  async exportSpriteRigToGlb(entityId: string): Promise<string | null> {
    const p = this.state.project;
    const doc = this.doc;
    const ent = doc?.getEntity(entityId);
    if (!p || !ent) return null;
    const mesh = ent.components[C3D.Mesh3D] as { spriteRig?: ReturnType<typeof makeSpriteRig3D>; material?: Record<string, unknown> } | undefined;
    const rigCfg = makeSpriteRig3D(mesh?.spriteRig);
    const { studio } = await import('../studio/store');
    const sp = rigCfg.spriteAsset ? studio.assets.get(rigCfg.spriteAsset) : undefined;
    const frontImg = sp ? spriteDataToRgba(sp, 0) : makeDemoSpriteRigImage();
    const avatar = new InflatedSpriteAvatar(frontImg, rigCfg);
    try {
      const glbBytes = await exportObject3DToGlb(avatar.root);
      const base = (ent.name || rigCfg.spriteAsset || 'sprite-rig-3d').replace(/[^A-Za-z0-9_-]+/g, '_');
      this.suppressWatchUntil = Date.now() + 1000;
      const rel = await saveModel3DBytes(p.dir, `${base}.glb`, glbBytes);
      await this.loadMocapAssets();
      this.notify('info', `Exported rigged 3D character to ${rel}!`);
      return rel;
    } finally {
      avatar.dispose();
    }
  }

  /** Spawn a Godot-style 3D node into the open scene with full undo/redo support. */
  add3DNode(
    kind: 'humanoid' | 'spriteRig' | 'sprite3d' | 'box' | 'sphere' | 'cylinder' | 'capsule' | 'cone' | 'plane' | 'torus' | 'light' | 'camera' | 'particles' | 'empty' | 'gltf',
    opts: { x?: number; y?: number; z?: number; parent?: string; modelAsset?: string; spriteAsset?: string; name?: string; mocap?: boolean } = {},
  ): EntityData | null {
    const doc = this.doc;
    if (!doc) return null;
    const cx = opts.x ?? Math.round(doc.map.width / 2);
    const cy = opts.y ?? 0;
    const cz = opts.z ?? Math.round(doc.map.height / 2);
    const t3 = makeTransform3D({ x: cx, y: cy, z: cz, ...(opts.parent ? { parent: opts.parent } : {}) });
    const tIso = { x: cx, y: cz, h: cy / LEVEL_HEIGHT_3D, facing: 2 };
    const components: Record<string, unknown> = {
      transform: tIso,
      [C3D.Transform3D]: t3,
    };

    let name = opts.name ?? '';
    const tags: string[] = [];

    if (kind === 'light') {
      name = name || 'Point Light 3D';
      components[C3D.Light3D] = makeLight3D({ kind: 'point', color: 0xffdf9a, intensity: 3.5, distance: 16 });
      components[C3D.Mesh3D] = makeMesh3D({ shape: 'sphere', radius: 0.16, material: { color: 0xfff3c4, emissive: 0xffd166, emissiveIntensity: 1.5, roughness: 0.2, metalness: 0, opacity: 1, transparent: false, wireframe: false, doubleSided: false, flatShading: false, castShadow: false, receiveShadow: false } });
    } else if (kind === 'camera') {
      name = name || 'Camera 3D';
      components[C3D.Camera3D] = makeCamera3D();
      components[C3D.Mesh3D] = makeMesh3D({ shape: 'cone', radius: 0.22, h: 0.45, material: { color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.4, roughness: 0.3, metalness: 0.5, opacity: 0.85, transparent: true, wireframe: false, doubleSided: false, flatShading: false, castShadow: false, receiveShadow: false } });
    } else if (kind === 'particles') {
      name = name || 'Particles 3D';
      components[C3D.Particles3D] = makeParticles3D();
      components[C3D.Mesh3D] = makeMesh3D({ shape: 'sphere', radius: 0.12, material: { color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 1.2, roughness: 0.3, metalness: 0.1, opacity: 0.8, transparent: true, wireframe: false, doubleSided: false, flatShading: false, castShadow: false, receiveShadow: false } });
    } else if (kind === 'humanoid') {
      name = name || 'Mocap Avatar 3D';
      components[C3D.Mesh3D] = makeMesh3D({ shape: 'humanoid' });
      if (opts.mocap !== false) {
        components.mocapAvatar = {
          source: 'live',
          clipName: '',
          trackBody: true,
          trackFace: true,
          trackHands: false,
          mirror: true,
          upperBodyOnly: false,
          rootMotion: true,
          smoothing: 0.45,
          loop: true,
          playbackSpeed: 1,
          autoStartCamera: false,
        };
      }
    } else if (kind === 'spriteRig') {
      name = name || (opts.spriteAsset ? `${opts.spriteAsset} (3D Rig)` : '2D→3D Rigged Character');
      components[C3D.Mesh3D] = makeMesh3D({
        shape: 'spriteRig',
        spriteRig: makeSpriteRig3D({ spriteAsset: opts.spriteAsset || '' }),
      });
      if (opts.mocap !== false) {
        components.mocapAvatar = {
          source: 'live',
          clipName: '',
          trackBody: true,
          trackFace: true,
          trackHands: false,
          mirror: true,
          upperBodyOnly: false,
          rootMotion: true,
          smoothing: 0.45,
          loop: true,
          playbackSpeed: 1,
          autoStartCamera: false,
        };
      }
    } else if (kind === 'sprite3d') {
      name = name || (opts.spriteAsset || '2D Sprite 3D');
      components[C3D.Sprite3D] = makeSprite3D({ spriteAsset: opts.spriteAsset || '' });
    } else if (kind === 'gltf') {
      name = name || (opts.modelAsset?.split('/').pop()?.replace(/\.(glb|gltf|vrm|fbx|obj|stl|ply)$/i, '') || '3D Model');
      components[C3D.Mesh3D] = makeMesh3D({ shape: 'gltf', modelAsset: opts.modelAsset || '' });
    } else if (kind === 'empty') {
      name = name || 'Node 3D';
      components[C3D.Mesh3D] = makeMesh3D({ shape: 'empty' });
    } else {
      name = name || `${kind.charAt(0).toUpperCase() + kind.slice(1)} 3D`;
      components[C3D.Mesh3D] = makeMesh3D({ shape: kind });
    }

    const [created] = doc.addEntities([{ name, tags, components }], `Add ${name}`);
    if (created) this.select([created.id]);
    return created ?? null;
  }

  /** Attach live, full clip, or layered Body + Face+Voice clips directly onto the selected 3D character. */
  attachMocapToSelection(opts: { source: 'live' | 'clip' | 'demo'; clipName?: string; faceClipName?: string }): boolean {
    const doc = this.doc;
    if (!doc) return false;
    let targetId = this.state.selection[0];
    if (!targetId) {
      const created = this.add3DNode('humanoid', { name: 'AI Mocap Hero', mocap: true });
      targetId = created?.id;
    }
    if (!targetId) return false;
    doc.updateEntities([targetId], 'Assign AI Mocap to character', (e) => {
      if (!e.components[C3D.Transform3D]) {
        const tIso = e.components.transform as { x?: number; y?: number; h?: number } | undefined;
        e.components[C3D.Transform3D] = makeTransform3D({ x: tIso?.x ?? 8, y: (tIso?.h ?? 0) * LEVEL_HEIGHT_3D, z: tIso?.y ?? 8 });
      }
      if (!e.components[C3D.Mesh3D]) {
        e.components[C3D.Mesh3D] = makeMesh3D({ shape: 'humanoid' });
      }
      const prev = (e.components.mocapAvatar as Record<string, unknown> | undefined) ?? {};
      e.components.mocapAvatar = {
        trackBody: true,
        trackFace: true,
        trackHands: false,
        mirror: true,
        upperBodyOnly: false,
        rootMotion: true,
        smoothing: 0.45,
        loop: true,
        playbackSpeed: 1,
        playClipAudio: true,
        autoStartCamera: opts.source === 'live',
        ...prev,
        source: opts.source,
        clipName: opts.clipName ?? (prev.clipName as string) ?? '',
        faceClipName: opts.faceClipName ?? (prev.faceClipName as string) ?? '',
      };
    });
    this.set({ renderMode: '3d', workspace: 'world' });
    this.notify(
      'info',
      opts.faceClipName
        ? `Assigned layered Body ("${opts.clipName || 'live'}") + Face/Voice ("${opts.faceClipName}") to character!`
        : opts.source === 'clip'
          ? `Assigned mocap clip "${opts.clipName}" to character.`
          : 'Attached Live AI Face & Body Tracking to character!',
    );
    return true;
  }
}

export const store = new AppStore();

export function useApp<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}
