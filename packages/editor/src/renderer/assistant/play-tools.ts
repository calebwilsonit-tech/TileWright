import type { ToolOutput } from '@tilewright/assistant';
import { C3D, vehicleState3D, type Entity, type RawInput } from '@tilewright/runtime';
import { store } from '../app/store';
import { viewportRef } from '../app/commands';
import { api } from '../project/api';
import { getPlay } from '../viewport/controller';
import { viewport3DRef } from '../viewport/viewport3d';
import { fail, json, requireDoc, requireEditing, type Proposal } from './tool-core';

function playEntity(e: Entity, sceneId?: string): unknown {
  return {
    id: e.id, sceneId, name: e.name, tags: [...e.tags], transform: e.get('transform'),
    transform3d: e.get(C3D.Transform3D), body3d: e.get(C3D.Body3D), vehicle: vehicleState3D(e),
    health: e.get('health'), scriptState: Object.fromEntries([...e.components].filter(([name]) => name.startsWith('state:script_'))),
  };
}

export function gameState(input: Record<string, unknown>): ToolOutput {
  const play = getPlay();
  if (!play || store.state.mode !== 'play') return { content: json({ playing: false, lastError: store.state.runtimeError?.headline ?? null }) };
  const { sim } = play;
  const sceneIds = new Map([...sim.runtime.ids].map(([id, runtime]) => [runtime, id]));
  const all = sim.world.all();
  const ref = input.target;
  const selected = typeof ref === 'string'
    ? all.filter((e) => sceneIds.get(e.id) === ref || String(e.id) === ref || e.name === ref)
    : all.slice(Number(input.offset ?? 0), Number(input.offset ?? 0) + Number(input.limit ?? 30));
  if (typeof ref === 'string' && selected.length !== 1) {
    return fail(selected.length ? 'Several live objects match. Use a scene or runtime ID.' : 'No live object matches that target.');
  }
  const player = all.find((e) => e.tags.has('player'));
  return { content: json({
    playing: true, paused: store.state.paused, scene: sim.runtime.scene, tick: sim.tick, modal: sim.modal, screens: sim.runtime.ui.stack,
    variables: Object.fromEntries(Object.entries(sim.runtime.vars).slice(0, 100)),
    player: player && playEntity(player, sceneIds.get(player.id)), total: all.length, entities: selected.map((e) => playEntity(e, sceneIds.get(e.id))),
  }) };
}

export async function takeScreenshot(input: Record<string, unknown>): Promise<ToolOutput> {
  requireDoc();
  const mode = store.state.mode === 'play' ? 'game' : 'editor';
  if (input.mode && input.mode !== mode) return fail(`The ${mode} is currently active.`);
  const windowView = input.view === 'window';
  let png: string | null | undefined;
  if (windowView) png = await api().assistant.capture();
  else if (store.state.workspace === 'world') {
    png = store.state.renderMode === '3d' ? viewport3DRef.current?.screenshot() : await viewportRef.current?.screenshot();
  }
  if (!png) return fail('The viewport could not be captured: it is hidden or cannot draw right now. Open the World workspace or use view: window.');
  return { content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
    { type: 'text', text: `The ${mode} ${windowView ? 'window' : 'viewport'} right now.` },
  ] };
}

export function preparePlayAction(name: string, input: Record<string, unknown>): Proposal | null {
  switch (name) {
    case 'save_scene': {
      const doc = requireEditing();
      return {
        tool: name, title: 'Save the open scene', lines: [store.state.scenePath ?? doc.name],
        async apply() {
          if (requireEditing() !== doc) return fail('The scene changed. Request the save again.');
          return await store.save() ? 'Saved the scene.' : fail('The scene could not be saved. Check the editor console.');
        },
      };
    }
    case 'start_play': {
      const doc = requireEditing();
      return {
        tool: name, title: 'Play the open scene', lines: [`Start "${doc.name}" in the editor. Trusted game scripts can execute.`], ask: 'code',
        async apply() {
          if (requireEditing() !== doc || !viewportRef.current) return fail('Open the World workspace for this scene first.');
          if (!store.allowScriptExecution()) return fail('Use the editor’s Trust project scripts command to allow this project to run.');
          store.play();
          if (!getPlay()) return fail('Play could not start. Check the editor Console.');
          return 'Play started.';
        },
      };
    }
    case 'stop_play': {
      const play = getPlay();
      if (!play) return fail('There is no game running.');
      return {
        tool: name, title: 'Stop Play', lines: ['End the current run and return to the scene editor.'],
        async apply() {
          if (getPlay() !== play) return fail('The Play session has changed.');
          store.stop();
          return 'Play stopped.';
        },
      };
    }
    case 'send_game_input': {
      const play = getPlay();
      if (!play || store.state.paused) return fail('Start or resume Play before sending input.');
      const inputs = input.inputs as { binding: string; value?: number }[];
      const raw: RawInput = Object.fromEntries(inputs.map(({ binding, value }) => [binding, value ?? 1]));
      const duration = Number(input.durationMs ?? 150);
      return {
        tool: name, title: 'Send input to the running game', lines: [`Hold ${Object.keys(raw).join(', ')} for ${duration} ms.`],
        async apply(signal) {
          if (getPlay() !== play || store.state.paused) return fail('The active Play session has changed or is paused.');
          const tick = play.sim.tick;
          await play.source.hold(raw, duration, signal);
          if (getPlay() !== play || play.sim.tick === tick) return fail('Play ended or did not advance while the controls were held.');
          return `Released input at game tick ${play.sim.tick}.`;
        },
      };
    }
    default:
      return null;
  }
}
