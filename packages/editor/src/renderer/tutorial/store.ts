import { useSyncExternalStore } from 'react';
import { getPlay } from '../viewport/controller';
import { store as app } from '../app/store';
import { TUTORIAL_STEPS, COURTYARD_STEPS, type TutorialContext } from './steps';

export interface TutorialState {
  lesson: '2d' | '3d';
  active: boolean;
  index: number;
  startedAt: number;
  finishedAt: number | null;
  sawGateOpen: boolean;
  sawCrystalReached: boolean;
}

const INITIAL: TutorialState = { lesson: '2d', active: false, index: 0, startedAt: 0, finishedAt: null, sawGateOpen: false, sawCrystalReached: false };

class TutorialStore {
  private state: TutorialState = INITIAL;
  private listeners = new Set<() => void>();
  private unsub: (() => void) | null = null;
  private timer: number | undefined;
  private projectDir: string | null = null;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = (): TutorialState => this.state;

  private set(patch: Partial<TutorialState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of [...this.listeners]) l();
  }

  get steps() {
    return this.state.lesson === '3d' ? COURTYARD_STEPS : TUTORIAL_STEPS;
  }

  start(lesson: '2d' | '3d' = '2d'): void {
    this.stopWatching();
    this.projectDir = app.state.project?.dir ?? null;
    this.set({ lesson, active: true, index: 0, startedAt: Date.now(), finishedAt: null, sawGateOpen: false, sawCrystalReached: false });
    this.unsub = app.subscribe(() => this.check());
    this.timer = window.setInterval(() => this.check(), 150);
  }

  close(): void {
    this.stopWatching();
    this.projectDir = null;
    this.set({ active: false });
  }

  private stopWatching(): void {
    this.unsub?.();
    this.unsub = null;
    window.clearInterval(this.timer);
  }

  next(): void {
    const last = this.steps.length - 1;
    if (this.state.index >= last) {
      this.set({ finishedAt: this.state.finishedAt ?? Date.now() });
      this.close();
      return;
    }
    const index = this.state.index + 1;
    this.set({ index, ...(index === last ? { finishedAt: Date.now() } : {}) });
    this.check();
  }

  back(): void {
    if (this.state.index > 0) this.set({ index: this.state.index - 1, finishedAt: null });
  }

  /** Has the current step been done? If so, move on. */
  private check(): void {
    if (!this.state.active) return;
    if (app.state.screen !== 'editor' || app.state.project?.dir !== this.projectDir) {
      this.close();
      return;
    }
    let saw = this.state.sawGateOpen;
    let sawCrystal = this.state.sawCrystalReached;
    const play = app.state.mode === 'play' ? getPlay() : null;
    if (play) {
      if (this.state.lesson === '3d') {
        const stage = play.sim.runtime.vars.courtyard_stage;
        const gateUp =
          stage === 'gate_open' ||
          stage === 'complete' ||
          play.sim.world.withTag('gate').some((e) => (e.get<{ y: number }>('transform3d')?.y ?? 0) > 1.5);
        const crystalHit =
          stage === 'complete' ||
          play.sim.runtime.vars.courtyard_complete === true ||
          play.sim.world.withTag('crystal').some((e) => (e.get<{ outputs: Record<string, boolean> }>('signals')?.outputs.occupied ?? false));
        if (gateUp && !saw) {
          saw = true;
          this.set({ sawGateOpen: true });
        }
        if (crystalHit && !sawCrystal) {
          sawCrystal = true;
          this.set({ sawCrystalReached: true });
        }
      } else if (!saw) {
        saw = play.sim.world.all().some((e) => e.has('gate') && (e.get<{ outputs: Record<string, boolean> }>('signals')?.outputs.isOpen ?? false));
        if (saw) this.set({ sawGateOpen: true });
      }
    }
    const step = this.steps[this.state.index];
    if (!step?.done) return;
    const ctx: TutorialContext = { doc: app.doc, mode: app.state.mode, sawGateOpen: saw, sawCrystalReached: sawCrystal };
    if (step.done(ctx)) this.next();
  }
}

export const tutorial = new TutorialStore();

export function useTutorial<T>(selector: (s: TutorialState) => T): T {
  return useSyncExternalStore(tutorial.subscribe, () => selector(tutorial.getState()));
}
