import { describe, expect, it } from 'vitest';
import { C, C3D, Simulation, TableSchema, loadScene, physicsSystem, pointerSnapshot, cameraSnapshot, type Transform3D, type TransformIso } from '@tilewright/runtime';
import { listTemplates, templateById } from './templates';
import { addStandardSystems, packsOfProject, setActivePacks } from '@tilewright/behaviors';

function start(id: string): { sim: Simulation; ids: Map<string, ReturnType<typeof loadScene> extends Map<string, infer E> ? E : never>; built: ReturnType<ReturnType<typeof templateById>['build']> } {
  const built = templateById(id).build('T');
  setActivePacks(packsOfProject(built.project));
  const sim = new Simulation(1);
  const ids = loadScene(sim, built.scene);
  addStandardSystems(sim, physicsSystem);
  return { sim, ids, built };
}

describe('the genre starters', () => {
  it('each one names the packs it needs, and nothing it does not', () => {
    const packs = Object.fromEntries(listTemplates().map((t) => [t.id, t.build('T').project.plugins]));
    expect(packs.empty).toEqual([]);
    expect(packs.tactics).toEqual(['combat', 'turns', 'controls']);
    expect(packs.builder).toEqual(['controls', 'sim']);
    expect(packs['point-and-click']).toContain('controls');
    expect(packs['action-adventure']).not.toContain('turns');
  });

  it('tactics: a battle starts by itself, blue goes first, and a click walks a soldier', () => {
    const { sim, ids } = start('tactics');
    for (let i = 0; i < 4; i++) sim.step({});
    const turns = sim.runtime.turns;
    expect(turns.active ? sim.world.get(turns.order[turns.index] ?? -1)?.name : undefined).toBe('Knight');
    const knight = ids.get('e1')!;
    const camera = { x: 0, y: 200, zoom: 1, w: 1280, h: 720 };
    const act = (cell: { x: number; y: number }, buttons = { primary: true }) => sim.step({ ...cameraSnapshot(camera), ...pointerSnapshot(cell, buttons) });
    act({ x: 3, y: 10 });
    sim.step({ ...cameraSnapshot(camera), ...pointerSnapshot({ x: 3, y: 10 }) });
    act({ x: 3, y: 7 });
    for (let i = 0; i < 90; i++) sim.step({ ...cameraSnapshot(camera), ...pointerSnapshot({ x: 3, y: 7 }) });
    const at = knight.get<TransformIso>(C.Transform)!;
    expect(Math.abs(at.y - 10.5)).toBeGreaterThan(1.5);
  });

  it('builder: the buildings table and its houses are real files, and gold is there to spend', () => {
    const { built } = start('builder');
    const table = TableSchema.parse(JSON.parse(built.files!['assets/tables/Buildings.table.json']!));
    expect(table.rows.map((r) => r.id)).toEqual(['house', 'wall']);
    expect(Object.keys(built.files!)).toContain('assets/prefabs/House.prefab.json');
    expect(built.scene.variables).toEqual([{ name: 'gold', value: 100 }]);
  });

  it('world-3d-mocap: synchronizes pad, latched gate, sign text, stepping off pad, and crystal completion', () => {
    const { sim } = start('world-3d-mocap');
    const hero = sim.world.withTag('player')[0]!;
    const gate = sim.world.withTag('gate')[0]!;
    const events: string[] = [];
    const messages: string[] = [];
    sim.events.on('courtyard-gate-open', () => events.push('gate'));
    sim.events.on('courtyard-complete', () => events.push('complete'));
    sim.events.on('message', (e) => messages.push(String(e.text ?? '')));

    expect(sim.runtime.vars.courtyard_stage).toBe('pad');
    expect(gate.get<{ text: string; playOnly?: boolean }>('label')).toMatchObject({
      text: 'Step on the green pad',
      playOnly: true,
    });

    // Step forward onto the green pad
    for (let i = 0; i < 45 && sim.runtime.vars.courtyard_stage === 'pad'; i++) {
      sim.step({ move_up: 1 });
    }
    expect(sim.runtime.vars.courtyard_stage).toBe('gate_open');
    expect(gate.get<{ text: string }>('label')?.text).toBe('Climb the steps to the blue crystal');
    expect(events).toEqual(['gate']);
    expect(messages).toHaveLength(1);

    // Step back off the pad and wait: gate stays latched open, sign never reverts, no duplicate unlock toast
    for (let i = 0; i < 30; i++) sim.step({ move_down: 1 });
    for (let i = 0; i < 30; i++) sim.step({});
    expect(gate.require<Transform3D>(C3D.Transform3D).y).toBeGreaterThan(2.5);
    expect(sim.runtime.vars.courtyard_stage).toBe('gate_open');
    expect(gate.get<{ text: string }>('label')?.text).toBe('Climb the steps to the blue crystal');
    expect(events).toEqual(['gate']);

    // Walk forward up the stairs, through the crystal, and even overshoot past it
    for (let i = 0; i < 140; i++) sim.step({ move_up: 1 });
    expect(sim.runtime.vars.courtyard_stage).toBe('complete');
    expect(sim.runtime.vars.courtyard_complete).toBe(true);
    expect(gate.get<{ text: string }>('label')?.text).toBe('Crystal reached! Press Esc to edit');
    expect(events).toEqual(['gate', 'complete']);
    expect(messages).toHaveLength(2);
    expect(hero.require<Transform3D>(C3D.Transform3D).z).toBeLessThan(7);

    // Restarting Play from the template scene resets stage, gate height, and sign text cleanly
    const restarted = start('world-3d-mocap').sim;
    const restartedGate = restarted.world.withTag('gate')[0]!;
    expect(restarted.runtime.vars.courtyard_stage).toBe('pad');
    expect(restarted.runtime.vars.courtyard_complete).toBe(false);
    expect(restartedGate.require<Transform3D>(C3D.Transform3D).y).toBeLessThan(1.5);
    expect(restartedGate.get<{ text: string; playOnly?: boolean }>('label')).toMatchObject({
      text: 'Step on the green pad',
      playOnly: true,
    });
  });

  it('every starter runs a second of game time without a problem', () => {
    for (const t of listTemplates()) {
      const { sim } = start(t.id);
      expect(() => {
        for (let i = 0; i < 60; i++) sim.step({});
      }, t.id).not.toThrow();
    }
  });
});
