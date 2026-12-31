import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, LogoMark, type IconName } from '../components/Icons';
import { COMMANDS } from './commands';
import { store, useApp } from './store';
import { openUpdateDialog } from './UpdateDialog';

type MenuId = 'file' | 'edit' | 'view' | 'scene' | 'project' | 'tools' | 'help';

interface MenuEntry {
  kind?: 'item' | 'sep' | 'label';
  label?: string;
  shortcut?: string;
  icon?: IconName;
  testId?: string;
  disabled?: boolean;
  checked?: boolean;
  onSelect?: () => void;
}

const runCmd = (id: string): void => {
  COMMANDS.find((c) => c.id === id)?.run();
};

const showPanel = (id: string): void => {
  document.dispatchEvent(new CustomEvent('tw:show-panel', { detail: id }));
};

export function MenuBar() {
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const barRef = useRef<HTMLElement>(null);
  const project = useApp((s) => s.project);
  const scenePath = useApp((s) => s.scenePath);
  const renderMode = useApp((s) => s.renderMode);
  const mode = useApp((s) => s.mode);
  const uiStyle = useApp((s) => s.uiStyle);
  const theme = useApp((s) => s.theme);
  const view = useApp((s) => s.view);
  const scriptsRestricted = useApp((s) => s.scriptsRestricted);
  useApp((s) => s.docVersion);
  const doc = store.doc;

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent): void => {
      if (!barRef.current?.contains(e.target as Node)) setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  const pendingFocus = useRef<'first' | 'last' | null>(null);
  useLayoutEffect(() => {
    if (!openMenu || !pendingFocus.current) return;
    const items = barRef.current!.querySelectorAll<HTMLButtonElement>('[role=menu] button:enabled');
    items[pendingFocus.current === 'first' ? 0 : items.length - 1]?.focus();
    pendingFocus.current = null;
  }, [openMenu]);

  const closeAnd = (fn: () => void) => (): void => {
    barRef.current?.querySelector<HTMLElement>('[aria-expanded=true]')?.focus();
    setOpenMenu(null);
    fn();
  };

  const menus: { id: MenuId; label: string; items: MenuEntry[] }[] = [
    {
      id: 'file',
      label: 'File',
      items: [
        { label: 'New scene…', icon: 'plus', testId: 'menu-new-scene', onSelect: () => document.dispatchEvent(new CustomEvent('tw:new-scene')) },
        { label: 'Save', shortcut: 'Ctrl+S', icon: 'save', testId: 'menu-save', onSelect: () => runCmd('file.save') },
        { label: 'Export game…', icon: 'export', testId: 'menu-export', onSelect: () => runCmd('file.export') },
        { kind: 'sep' },
        { label: 'Close project (Home)', icon: 'home', testId: 'menu-close-project', onSelect: () => void store.requestCloseProject() },
      ],
    },
    {
      id: 'edit',
      label: 'Edit',
      items: [
        { label: 'Undo', shortcut: 'Ctrl+Z', icon: 'undo', testId: 'menu-undo', disabled: !doc?.history.canUndo, onSelect: () => runCmd('edit.undo') },
        { label: 'Redo', shortcut: 'Ctrl+Y', icon: 'redo', testId: 'menu-redo', disabled: !doc?.history.canRedo, onSelect: () => runCmd('edit.redo') },
        { kind: 'sep' },
        { label: 'Copy', shortcut: 'Ctrl+C', icon: 'copy', onSelect: () => runCmd('edit.copy') },
        { label: 'Paste', shortcut: 'Ctrl+V', onSelect: () => runCmd('edit.paste') },
        { label: 'Duplicate', shortcut: 'Ctrl+D', onSelect: () => runCmd('edit.duplicate') },
        { label: 'Delete', shortcut: 'Del', icon: 'trash', onSelect: () => runCmd('edit.delete') },
        { kind: 'sep' },
        { label: 'Select all', shortcut: 'Ctrl+A', onSelect: () => runCmd('edit.selectAll') },
        { label: 'Deselect', shortcut: 'Esc', onSelect: () => runCmd('edit.deselect') },
        { kind: 'sep' },
        { label: 'History', icon: 'history', testId: 'menu-edit-history', onSelect: () => showPanel('history') },
      ],
    },
    {
      id: 'view',
      label: 'View',
      items: [
        {
          label: renderMode === '3d' ? 'Switch to 2D Iso viewport' : 'Switch to 3D viewport',
          icon: 'cube',
          testId: 'menu-toggle-rendermode',
          onSelect: () => store.setRenderMode(renderMode === '3d' ? '2d' : '3d'),
        },
        ...(renderMode === '2d'
          ? [
              { kind: 'sep' as const },
              { label: 'Grid', shortcut: 'Ctrl+G', checked: view.grid, onSelect: () => runCmd('view.grid') },
              { label: 'Collision colours', shortcut: 'Ctrl+Shift+C', checked: view.collision, onSelect: () => runCmd('view.collision') },
              { label: 'Height numbers', shortcut: 'Ctrl+Shift+H', checked: view.heightLabels, onSelect: () => runCmd('view.heights') },
              { label: 'Frame whole map', shortcut: 'Home', onSelect: () => runCmd('view.frame') },
            ]
          : []),
        { kind: 'sep' },
        {
          label: theme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme',
          icon: theme === 'dark' ? 'sun' : 'moon',
          testId: 'menu-theme',
          onSelect: () => store.setTheme(theme === 'dark' ? 'light' : 'dark'),
        },
        { label: uiStyle === 'classic' ? 'Switch to Studio style' : 'Switch to Classic style', icon: 'window', testId: 'menu-style', onSelect: () => store.setUiStyle(uiStyle === 'classic' ? 'studio' : 'classic') },
        { label: 'Accessibility…', icon: 'settings', testId: 'menu-access', onSelect: () => document.dispatchEvent(new CustomEvent('tw:accessibility')) },
        { label: 'Keyboard shortcuts…', icon: 'sliders', testId: 'menu-shortcuts', onSelect: () => document.dispatchEvent(new CustomEvent('tw:shortcuts')) },
        { kind: 'sep' },
        { label: 'Named layouts…', icon: 'layers', testId: 'menu-layouts', onSelect: () => document.dispatchEvent(new CustomEvent('tw:layouts')) },
        { label: 'Reset panel layout', icon: 'grid', testId: 'menu-reset-layout', onSelect: () => document.dispatchEvent(new CustomEvent('tw:reset-layout')) },
      ],
    },
    {
      id: 'scene',
      label: 'Scene',
      items: [
        { label: 'New scene…', icon: 'plus', testId: 'menu-scene-new', onSelect: () => document.dispatchEvent(new CustomEvent('tw:new-scene')) },
        ...(project?.project.scenes.length
          ? [
              { kind: 'sep' as const },
              { kind: 'label' as const, label: 'Scenes' },
              ...project.project.scenes.map((s) => ({
                label: s.replace(/^scenes\//, '').replace(/\.scene\.json$/, ''),
                checked: s === scenePath,
                onSelect: () => void store.openScene(s),
              })),
            ]
          : []),
        { kind: 'sep' },
        ...(renderMode === '3d'
          ? [
              { label: 'Import 3D model…', icon: 'download' as const, onSelect: () => document.dispatchEvent(new CustomEvent('tw:open-model-hub')) },
              { label: 'Show 3D Scene Tree', icon: 'cube' as const, onSelect: () => showPanel('sceneTree') },
            ]
          : [
              { label: 'Autotiling…', icon: 'grid' as const, onSelect: () => document.dispatchEvent(new CustomEvent('tw:autotile')) },
              { label: 'Show Tools', icon: 'tool' as const, onSelect: () => showPanel('tools') },
              { label: 'Show Tiles', icon: 'grid' as const, onSelect: () => showPanel('tiles') },
              { label: 'Show Layers', icon: 'layers' as const, onSelect: () => showPanel('layers') },
            ]),
      ],
    },
    {
      id: 'project',
      label: 'Project',
      items: [
        { label: 'Project settings…', icon: 'settings', testId: 'menu-project-settings', onSelect: () => document.dispatchEvent(new CustomEvent('tw:project-settings')) },
        { label: 'Translations…', icon: 'globe', testId: 'menu-translations', onSelect: () => document.dispatchEvent(new CustomEvent('tw:translations')) },
        {
          label: 'Check whole project',
          icon: 'check',
          onSelect: () => {
            showPanel('problems');
            void store.checkWholeProject();
          },
        },
        { kind: 'sep' },
        { label: 'Run in window', shortcut: 'F8', icon: 'window', testId: 'menu-run-window', onSelect: () => void store.runInWindow() },
        ...(scriptsRestricted
          ? [{ label: 'Trust project scripts…', icon: 'alert' as const, onSelect: () => void store.trustProjectScripts() }]
          : []),
      ],
    },
    {
      id: 'tools',
      label: 'Tools',
      items: [
        { kind: 'label', label: 'Game logic' },
        { label: 'Event sheets', icon: 'book', testId: 'menu-tool-events', onSelect: () => showPanel('events') },
        { label: 'Logic graphs', icon: 'workflow', testId: 'menu-tool-graphs', onSelect: () => showPanel('graphs') },
        { label: 'Story and dialogue', icon: 'book', testId: 'menu-tool-story', onSelect: () => showPanel('story') },
        { label: 'Data tables', icon: 'table', testId: 'menu-tool-data', onSelect: () => showPanel('data') },
        { kind: 'sep' },
        { kind: 'label', label: 'Art and sound' },
        { label: 'Sprite studio', shortcut: 'Ctrl+2', icon: 'image', testId: 'menu-tool-sprites', onSelect: () => store.set({ workspace: 'sprites' }) },
        { label: 'AI Mocap studio', icon: 'camera', testId: 'menu-tool-mocap', onSelect: () => store.set({ workspace: 'mocap' }) },
        { label: '3D Keyframe animator', icon: 'film', testId: 'menu-tool-anim3d', onSelect: () => store.set({ workspace: 'anim3d' }) },
        { label: 'Sound mixer', icon: 'sliders', testId: 'menu-tool-mixer', onSelect: () => showPanel('mixer') },
        { kind: 'sep' },
        { kind: 'label', label: 'Build and generate' },
        { label: 'Claude', icon: 'sparkles', testId: 'menu-tool-assistant', onSelect: () => showPanel('assistant') },
        { label: 'Generate', icon: 'wand', testId: 'menu-tool-generate', onSelect: () => showPanel('generate') },
        { label: 'Structures', icon: 'cube', testId: 'menu-tool-structures', onSelect: () => showPanel('structures') },
        { label: 'Library', icon: 'folder', testId: 'menu-tool-library', onSelect: () => showPanel('library') },
        { label: 'Hub', icon: 'globe', testId: 'menu-tool-hub', onSelect: () => showPanel('hub') },
        { kind: 'sep' },
        { kind: 'label', label: 'Testing' },
        { label: 'Playbot', icon: 'bot', testId: 'menu-tool-playbot', onSelect: () => showPanel('playbot') },
        { label: 'What fired', icon: 'terminal', testId: 'menu-tool-trace', onSelect: () => showPanel('trace') },
      ],
    },
    {
      id: 'help',
      label: 'Help',
      items: [
        { label: 'Search commands…', shortcut: 'Ctrl+K', icon: 'search', onSelect: () => document.dispatchEvent(new CustomEvent('tw:palette')) },
        { label: 'Keyboard shortcuts…', icon: 'sliders', onSelect: () => document.dispatchEvent(new CustomEvent('tw:shortcuts')) },
        { label: 'Start the tutorial', icon: 'book', onSelect: () => runCmd('help.tutorial') },
        { kind: 'sep' },
        { label: 'Check for updates…', icon: 'download', onSelect: openUpdateDialog },
      ],
    },
  ];

  const navigate = (event: React.KeyboardEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement;
    const group = target.closest('.menubar-item-wrap');
    if (!group) return;
    const triggers = [...barRef.current!.querySelectorAll<HTMLButtonElement>('.menubar-trigger')];
    const trigger = group.querySelector<HTMLButtonElement>('.menubar-trigger')!;
    const index = triggers.indexOf(trigger);
    const key = event.key;
    if (key === 'Tab') { setOpenMenu(null); return; }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Escape'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Escape') {
      setOpenMenu(null);
      trigger.focus();
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const next = (index + (key === 'ArrowLeft' ? -1 : 1) + menus.length) % menus.length;
      triggers[next]!.focus();
      if (openMenu) {
        pendingFocus.current = 'first';
        setOpenMenu(menus[next]!.id);
      }
    } else {
      const down = key === 'ArrowDown';
      const items = [...group.querySelectorAll<HTMLButtonElement>('[role=menu] button:enabled')];
      if (!items.length) {
        pendingFocus.current = down ? 'first' : 'last';
        setOpenMenu(menus[index]!.id);
      } else {
        const current = items.indexOf(target as HTMLButtonElement);
        const next = current < 0 ? (down ? 0 : items.length - 1) : (current + (down ? 1 : -1) + items.length) % items.length;
        items[next]!.focus();
      }
    }
  };

  return (
    <nav onKeyDown={navigate} className="menubar" ref={barRef} role="menubar" aria-label="Editor menu" data-testid="menubar">
      <button
        className="menubar-brand brand"
        data-testid="btn-home"
        title="Back to Home"
        aria-label="Back to Home"
        onClick={() => void store.requestCloseProject()}
      >
        <LogoMark size={13} />
      </button>

      {menus.map((m) => {
        const isOpen = openMenu === m.id;
        return (
          <div key={m.id} className="menubar-item-wrap">
            <button
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={isOpen}
              data-testid={`menu-${m.id}`}
              className={`menubar-trigger${isOpen ? ' open' : ''}`}
              onClick={() => setOpenMenu(isOpen ? null : m.id)}
              onMouseEnter={() => {
                if (openMenu && openMenu !== m.id) setOpenMenu(m.id);
              }}
            >
              {m.label}
            </button>
            {isOpen && (
              <div
                className={`menubar-dropdown${m.id === 'tools' ? ' menubar-tools-grid' : ''}`}
                role="menu"
                data-testid={`menu-dropdown-${m.id}`}
              >
                {m.id === 'tools' ? (() => {
                  const groups: { title: string; entries: MenuEntry[] }[] = [];
                  for (const item of m.items) {
                    if (item.kind === 'sep') continue;
                    if (item.kind === 'label') {
                      groups.push({ title: item.label ?? '', entries: [] });
                    } else {
                      if (groups.length === 0) groups.push({ title: '', entries: [] });
                      groups[groups.length - 1]!.entries.push(item);
                    }
                  }
                  return groups.map((g, gi) => (
                    <div key={`tg-${gi}`} className="menubar-tools-group">
                      {g.title && <div className="menubar-label">{g.title}</div>}
                      {g.entries.map((item, idx) => (
                        <button
                          key={`${item.label}-${idx}`}
                          role="menuitem"
                          data-testid={item.testId}
                          disabled={item.disabled}
                          onClick={closeAnd(() => item.onSelect?.())}
                        >
                          {item.icon ? <Icon name={item.icon} size={13} /> : <span style={{ width: 13, display: 'inline-block' }} />}
                          <span>{item.label}</span>
                          {item.shortcut && <span className="menu-key">{item.shortcut}</span>}
                        </button>
                      ))}
                    </div>
                  ));
                })() : m.items.map((item, idx) => {
                  if (item.kind === 'sep') return <div key={`sep-${idx}`} className="menubar-sep" role="separator" />;
                  if (item.kind === 'label') return <div key={`lbl-${idx}`} className="menubar-label">{item.label}</div>;
                  return (
                    <button
                      key={`${item.label}-${idx}`}
                      role="menuitem"
                      data-testid={item.testId}
                      disabled={item.disabled}
                      onClick={closeAnd(() => item.onSelect?.())}
                    >
                      {item.checked !== undefined ? (
                        <Icon name="check" size={13} style={{ opacity: item.checked ? 1 : 0 }} />
                      ) : item.icon ? (
                        <Icon name={item.icon} size={13} />
                      ) : (
                        <span style={{ width: 13, display: 'inline-block' }} />
                      )}
                      <span>{item.label}</span>
                      {item.shortcut && <span className="menu-key">{item.shortcut}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      <div className="menubar-right">
        <span className="menubar-project" data-testid="project-name" title={project?.project.name}>
          {project?.project.name}
        </span>
        {mode === 'edit' && project && project.project.scenes.length > 0 && (
          <select
            className="menubar-scene-select"
            data-testid="scene-select"
            aria-label="Scene"
            value={scenePath ?? ''}
            onChange={(e) => void store.openScene(e.target.value)}
          >
            {project.project.scenes.map((s) => (
              <option key={s} value={s}>
                {s.replace(/^scenes\//, '').replace(/\.scene\.json$/, '')}
              </option>
            ))}
          </select>
        )}
        <span aria-hidden="true">·</span>
        <span>{doc?.dirty ? 'Unsaved' : 'Saved'}</span>
      </div>
    </nav>
  );
}
