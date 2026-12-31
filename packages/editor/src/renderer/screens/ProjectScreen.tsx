import { ModalBackdrop } from '../components/ModalBackdrop';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useApp, store } from '../app/store';
import { listTemplates } from '../project/templates';
import { Toasts } from '../app/Chrome';
import { openUpdateDialog, useUpdateStatus } from '../app/UpdateDialog';
import { tutorial } from '../tutorial/store';
import { api } from '../project/api';
import { Icon, LogoMark, type IconName } from '../components/Icons';
import world3dThumb from '../assets/thumbs/world-3d-mocap.jpg';
import desertRallyThumb from '../assets/thumbs/desert-rally.jpg';
import sideThumb from '../assets/thumbs/side-scroller-25d.jpg';
import topThumb from '../assets/thumbs/hd2d-top-down.jpg';
import starterRoomThumb from '../assets/thumbs/starter-room.jpg';
import tutorialRoomThumb from '../assets/thumbs/tutorial-room.jpg';

const SAMPLE_THUMBS: Record<string, string> = Object.fromEntries(
  Object.entries(import.meta.glob<string>('../assets/thumbs/*.jpg', { eager: true, import: 'default' }))
    .map(([file, url]) => [file.replace(/^.*\//, '').replace(/\.jpg$/, ''), url]),
);

type HubTab = 'home' | 'projects' | 'samples' | 'learn' | 'studios';

const previews: Record<string, string> = {
  'world-3d-mocap': world3dThumb,
  'desert-rally': desertRallyThumb,
  'side-scroller-25d': sideThumb,
  'hd2d-top-down': topThumb,
  'starter-room': starterRoomThumb,
};

const featured: Record<string, string> = {
  'world-3d-mocap': 'Third person',
  'desert-rally': 'Cars and tracks',
  'side-scroller-25d': 'Depth, side view',
  'starter-room': 'Isometric heights',
  empty: 'Start empty',
};

function dimension(id: string): string {
  if (id === 'world-3d-mocap' || id === 'desert-rally') return '3D';
  if (id === 'side-scroller-25d' || id === 'hd2d-top-down') return '2.5D';
  return '2D';
}

function formatRelativeDay(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfDay) / 86_400_000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function ProjectScreen() {
  const recent = useApp((s) => s.recent);
  const busy = useApp((s) => s.busy || s.navigating);
  const projectsFolder = useApp((s) => s.projectsFolder);
  const theme = useApp((s) => s.theme);
  const update = useUpdateStatus();
  const [tab, setTab] = useState<HubTab>('home');
  const [version, setVersion] = useState('');
  const [name, setName] = useState('My Game');
  const [template, setTemplate] = useState(listTemplates()[0]!.id);
  const [showNew, setShowNew] = useState(false);
  const [samples, setSamples] = useState<{ id: string; name: string; thumbnail?: string }[]>([]);

  useEffect(() => {
    api().samples.list().then(setSamples, () => setSamples([]));
    api().info().then((info) => setVersion(info.version), () => undefined);
  }, []);

  const selectedCard = useRef<HTMLLabelElement>(null);
  useLayoutEffect(() => {
    if (showNew) selectedCard.current?.scrollIntoView({ block: 'nearest' });
  }, [showNew, template]);

  const allTemplates = listTemplates();
  const featuredCards = Object.keys(featured).flatMap((id) => allTemplates.filter((t) => t.id === id));

  const openNewModal = (tplId?: string): void => {
    if (tplId) setTemplate(tplId);
    setShowNew(true);
  };

  const latest = recent[0] ?? null;
  const featuredSample = samples[0] ?? null;

  const navItems: { id: HubTab; label: string; icon: IconName }[] = [
    { id: 'home', label: 'Home', icon: 'grid' },
    { id: 'projects', label: 'My projects', icon: 'folder' },
    { id: 'samples', label: 'Samples', icon: 'cube' },
    { id: 'learn', label: 'Learn', icon: 'book' },
    { id: 'studios', label: 'Studios', icon: 'tool' },
  ];

  const renderRecentCards = (items: typeof recent) =>
    items.map((r) => (
      <div key={r.dir} className="hub-card-wrap">
        <button className="hub-card" data-testid="recent-item" disabled={busy} onClick={() => void store.openRecent(r.dir)} title={r.dir}>
          <div className="hub-card-thumb">
            {r.thumbnail ? <img src={r.thumbnail} alt="" /> : <Icon name="folder" size={32} />}
          </div>
          <div className="hub-card-body">
            <span className="hub-card-title">{r.name}</span>
            <span className="hub-card-sub">{formatRelativeDay(r.opened)}</span>
          </div>
        </button>
        <button
          className="hub-card-forget"
          title="Remove from recent list (does not delete files)"
          aria-label={`Forget ${r.name}`}
          onClick={() => void store.forgetRecent(r.dir)}
        >
          <Icon name="close" size={12} />
        </button>
      </div>
    ));

  const renderSampleCards = () =>
    samples.map((s) => {
      const thumb = s.thumbnail ?? SAMPLE_THUMBS[s.id];
      return (
        <button key={s.id} className="hub-card" data-testid={`sample-${s.id}`} disabled={busy} onClick={() => void store.openSample(s.id)}>
          <div className="hub-card-thumb">
            {thumb ? <img src={thumb} alt="" /> : <Icon name="cube" size={32} />}
          </div>
          <div className="hub-card-body">
            <span className="hub-card-title">{s.name}</span>
            <span className="hub-card-sub">Open copy</span>
          </div>
        </button>
      );
    });

  const renderTutorialCard = () => (
    <button
      className="hub-card"
      data-testid="btn-tutorial"
      disabled={busy}
      onClick={() => void store.newProjectUnique('Tutorial Room', 'empty-iso').then((ok) => ok && tutorial.start())}
    >
      <div className="hub-card-thumb">
        <img src={tutorialRoomThumb} alt="" />
      </div>
      <div className="hub-card-body">
        <span className="hub-card-title">Tutorial</span>
        <span className="hub-card-sub">Build a puzzle room, 10 min</span>
      </div>
    </button>
  );

  return (
    <div className="hub" data-testid="project-screen">
      <aside className="hub-side" aria-label="Hub navigation">
        <div className="hub-brand">
          <LogoMark size={16} />
          <span>Tilewright</span>
        </div>
        {navItems.map((item) => (
          <button
            key={item.id}
            data-testid={`hub-nav-${item.id}`}
            className={`hub-nav${tab === item.id ? ' on' : ''}`}
            aria-current={tab === item.id ? 'page' : undefined}
            onClick={() => setTab(item.id)}
          >
            <Icon name={item.icon} size={15} />
            <span>{item.label}</span>
          </button>
        ))}

        <div className="grow" />

        <button
          className="hub-nav muted-nav"
          data-testid="btn-theme"
          onClick={() => store.setTheme(theme === 'dark' ? 'light' : 'dark')}
          title="Switch light / dark theme"
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={14} />
          <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
        </button>
        <button
          className="hub-nav muted-nav"
          data-testid="btn-access"
          onClick={() => document.dispatchEvent(new CustomEvent('tw:accessibility'))}
          title="Settings & accessibility: zoom, colour-blind palette, reduced motion"
        >
          <Icon name="settings" size={14} />
          <span>Settings</span>
        </button>
        <button
          className="hub-nav muted-nav"
          data-testid="btn-updates"
          onClick={openUpdateDialog}
          title="Check for Tilewright updates"
        >
          <span>
            {update.status === 'available' || update.status === 'ready'
              ? `Update v${update.latest}`
              : `Version ${version || '0.10.0'}`}
          </span>
        </button>
      </aside>

      <main className="hub-main">
        {tab === 'home' && (
          <>
            <section className={`hub-hero${latest ? '' : ' hub-hero--welcome'}`} data-testid="hub-continue-banner">
              {latest ? (
                <>
                  {latest.thumbnail ? <img className="hub-hero-img" src={latest.thumbnail} alt="" /> : <div className="hub-hero-fallback" />}
                  <div className="hub-hero-shade">
                    <span className="hub-hero-kicker">Continue where you left off</span>
                    <h1 className="hub-hero-title">{latest.name}</h1>
                    <button className="primary tw-btn-icon" data-testid="btn-continue-project" disabled={busy} onClick={() => void store.openRecent(latest.dir)}>
                      <Icon name="play" size={14} />
                      <span>Open</span>
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {(featuredSample?.thumbnail ?? (featuredSample ? SAMPLE_THUMBS[featuredSample.id] : undefined) ?? tutorialRoomThumb) ? (
                    <img
                      className="hub-hero-img"
                      src={featuredSample?.thumbnail ?? (featuredSample ? SAMPLE_THUMBS[featuredSample.id] : undefined) ?? tutorialRoomThumb}
                      alt=""
                    />
                  ) : (
                    <div className="hub-hero-fallback" />
                  )}
                  <div className="hub-hero-shade">
                    <span className="hub-hero-kicker">Guided start &amp; playable sample</span>
                    <h1 className="hub-hero-title">{featuredSample ? featuredSample.name : 'Build your first world'}</h1>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        className="primary tw-btn-icon"
                        data-testid="btn-continue-project"
                        disabled={busy}
                        onClick={() => void store.newProjectUnique('Courtyard lesson', 'world-3d-mocap').then((ok) => ok && tutorial.start('3d'))}
                      >
                        <Icon name="book" size={14} />
                        <span>Try 3-min 3D lesson</span>
                      </button>
                      {featuredSample && (
                        <button className="tw-btn-icon" disabled={busy} onClick={() => void store.openSample(featuredSample.id)}>
                          <Icon name="cube" size={14} />
                          <span>Open {featuredSample.name}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </section>

            <section>
              <div className="hub-section-head">
                <h2>Start a new game</h2>
                <span className="grow" />
                <button className="tw-btn-icon" data-testid="btn-open-project" disabled={busy} onClick={() => void store.openProjectDialog()}>
                  <Icon name="folder" size={14} />
                  <span>Open project</span>
                </button>
                <button className="primary tw-btn-icon" data-testid="btn-new-project" disabled={busy} onClick={() => openNewModal()}>
                  <Icon name="plus" size={14} />
                  <span>New game</span>
                </button>
              </div>
              <div className="hub-cards" style={{ marginTop: 10 }} data-testid="hub-template-cards">
                {featuredCards.map((c) => (
                  <button
                    key={c.id}
                    className="hub-card"
                    data-testid={`hub-template-${c.id}`}
                    disabled={busy}
                    onClick={() => openNewModal(c.id)}
                  >
                    <div className="hub-card-thumb">
                      {previews[c.id] ? <img src={previews[c.id]} alt="" /> : <Icon name={'plus'} size={34} />}
                    </div>
                    <div className="hub-card-body">
                      <span className="hub-card-title">{c.name}</span>
                      <span className="hub-card-sub">{featured[c.id]}</span>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            <section>
              <div className="hub-section-head">
                <h2>Recent projects and samples</h2>
              </div>
              <div className="hub-cards" style={{ marginTop: 10 }} data-testid="recent-list">
                {renderRecentCards(recent.slice(0, 6))}
                {renderSampleCards()}
                {renderTutorialCard()}
              </div>
            </section>
          </>
        )}

        {tab === 'projects' && (
          <section>
            <div className="hub-section-head">
              <h2>My projects</h2>
              <span className="grow" />
              <button className="tw-btn-icon" data-testid="btn-open-project" disabled={busy} onClick={() => void store.openProjectDialog()}>
                <Icon name="folder" size={14} />
                <span>Open project</span>
              </button>
              <button className="primary tw-btn-icon" data-testid="btn-new-project" disabled={busy} onClick={() => openNewModal()}>
                <Icon name="plus" size={14} />
                <span>New game</span>
              </button>
            </div>
            <div className="row" style={{ alignItems: 'center', marginTop: 10 }}>
              <span className="muted">Projects folder:</span>
              <span className="muted" data-testid="projects-folder">{projectsFolder}</span>
              <button data-testid="btn-projects-folder" disabled={busy} onClick={() => void store.chooseProjectsFolder()}>
                Change…
              </button>
            </div>
            {recent.length === 0 ? (
              <p className="hint">Projects you open or create appear here with thumbnails.</p>
            ) : (
              <div className="hub-cards" data-testid="recent-list">
                {renderRecentCards(recent)}
              </div>
            )}
          </section>
        )}

        {tab === 'samples' && (
          <section>
            <div className="hub-section-head">
              <h2>Samples</h2>
            </div>
            <p className="hint">Finished example games and starter worlds. Opening a sample saves an editable copy in your Projects folder.</p>
            <div className="hub-cards" style={{ marginTop: 10 }}>
              {renderSampleCards()}
              {featuredCards.filter((c) => c.id !== 'empty').map((c) => (
                <button key={c.id} className="hub-card" disabled={busy} onClick={() => openNewModal(c.id)}>
                  <div className="hub-card-thumb">
                    {previews[c.id] ? <img src={previews[c.id]} alt="" /> : <Icon name={'plus'} size={34} />}
                  </div>
                  <div className="hub-card-body">
                    <span className="hub-card-title">{c.name}</span>
                    <span className="hub-card-sub">Create from template</span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {tab === 'learn' && (
          <section>
            <div className="hub-section-head">
              <h2>Learn Tilewright</h2>
            </div>
            <p className="hint">Step-by-step interactive walkthroughs built right into the editor.</p>
            <div className="hub-cards" style={{ marginTop: 10 }}>
              <button className="hub-card" data-testid="btn-tutorial-3d" disabled={busy}
                onClick={() => void store.newProjectUnique('Courtyard lesson', 'world-3d-mocap').then((ok) => ok && tutorial.start('3d'))}>
                <div className="hub-card-thumb"><img src={world3dThumb} alt="" /></div>
                <div className="hub-card-body">
                  <span className="hub-card-title">Open the 3D gate</span>
                  <span className="hub-card-sub">Play and explore a trigger, 3 min</span>
                </div>
              </button>
              {renderTutorialCard()}
            </div>
          </section>
        )}

        {tab === 'studios' && (
          <section>
            <div className="hub-section-head">
              <h2>Standalone studios</h2>
            </div>
            <p className="hint">Launch motion capture or keyframe animation tools without opening a project.</p>
            <div className="hub-cards" style={{ marginTop: 10 }}>
              <button
                className="hub-card"
                data-testid="btn-standalone-mocap"
                onClick={() => store.set({ workspace: 'mocap' })}
              >
                <div className="hub-card-thumb">
                  <Icon name="camera" size={34} />
                </div>
                <div className="hub-card-body">
                  <span className="hub-card-title">AI Mocap Studio</span>
                  <span className="hub-card-sub">Face &amp; body motion capture</span>
                </div>
              </button>
              <button
                className="hub-card"
                data-testid="btn-standalone-anim3d"
                onClick={() => store.set({ workspace: 'anim3d' })}
              >
                <div className="hub-card-thumb">
                  <Icon name="film" size={34} />
                </div>
                <div className="hub-card-body">
                  <span className="hub-card-title">3D Keyframe Animator</span>
                  <span className="hub-card-sub">Pose &amp; clip authoring</span>
                </div>
              </button>
            </div>
          </section>
        )}
      </main>

      {showNew && (
        <ModalBackdrop dismiss={() => setShowNew(false)}>
          <div className="dialog wide" role="dialog" aria-label="New game" data-testid="new-project-modal" onMouseDown={(e) => e.stopPropagation()}>
            <h2>Start a new game</h2>
            <label className="field">
              <span>Project name</span>
              <input
                autoFocus
                data-testid="project-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && name.trim() && !busy) {
                    setShowNew(false);
                    void store.newProject(name, template);
                  }
                }}
              />
            </label>
            <div className="row" style={{ alignItems: 'center', margin: '6px 0' }}>
              <span className="muted" style={{ fontSize: 12 }}>Folder:</span>
              <span className="muted" style={{ fontSize: 12, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} data-testid="projects-folder">
                {projectsFolder}
              </span>
              <button data-testid="btn-projects-folder" disabled={busy} onClick={() => void store.chooseProjectsFolder()}>
                Change…
              </button>
            </div>
            <div className="hub-modal-templates" role="radiogroup" aria-label="Template">
              {['3D', '2.5D', '2D'].map((group) => (
                <section key={group} aria-label={group}>
                  <h3>{group}</h3>
                  {allTemplates.filter((item) => dimension(item.id) === group).map((t) => (
                    <label key={t.id} ref={template === t.id ? selectedCard : null} className={`template${template === t.id ? ' on' : ''}`}>
                      <input
                        type="radio"
                        name="template"
                        data-testid={`template-${t.id}`}
                        checked={template === t.id}
                        onChange={() => setTemplate(t.id)}
                      />
                      {previews[t.id] ? <img src={previews[t.id]} alt="" /> : <Icon name={t.id === 'empty' ? 'plus' : 'grid'} size={24} />}
                      <strong>{t.name}</strong>
                      <span>{t.description}</span>
                    </label>
                  ))}
                </section>
              ))}
            </div>
            <div className="row end">
              <button onClick={() => setShowNew(false)}>Cancel</button>
              <button
                className="primary"
                data-testid="btn-create-project"
                disabled={busy || !name.trim()}
                onClick={() => {
                  setShowNew(false);
                  void store.newProject(name, template);
                }}
              >
                Create project
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      <Toasts />
    </div>
  );
}
