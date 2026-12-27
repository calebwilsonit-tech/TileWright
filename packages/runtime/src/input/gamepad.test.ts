import { describe, expect, it } from 'vitest';
import { buttonName, DomInputSource, padKindOf } from '@tilewright/runtime';

type Pad = { id: string; connected: boolean; axes: number[]; buttons: { pressed: boolean; value: number }[]; vibrationActuator?: unknown };
const pad = (id: string, shakes: unknown[] = []): Pad => ({
  id,
  connected: true,
  axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
  vibrationActuator: { playEffect: async (kind: string, o: object) => void shakes.push({ kind, ...o }) },
});
const press = (p: Pad, i: number, on: boolean): void => void (p.buttons[i] = { pressed: on, value: on ? 1 : 0 });

function source(pads: Pad[]) {
  const on = new Map<string, (e: unknown) => void>();
  const target = { addEventListener: (t: string, f: (e: unknown) => void) => void on.set(t, f), removeEventListener: () => undefined } as unknown as Window;
  return { input: new DomInputSource(target, () => pads as never), fire: (type: string, e: object) => on.get(type)?.({ target: null, preventDefault() {}, ...e }) };
}

describe('gamepads', () => {
  it('knows an Xbox pad from a PlayStation one, also when both call themselves a wireless controller', () => {
    expect(padKindOf('Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)')).toBe('xbox');
    expect(padKindOf('Xbox 360 Controller (XInput STANDARD GAMEPAD)')).toBe('xbox');
    expect(padKindOf('Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)')).toBe('ps');
    expect(padKindOf('DualSense Wireless Controller')).toBe('ps');
    expect(padKindOf(undefined)).toBe('xbox');
  });

  it('names what is printed on the key or button', () => {
    const jump = ['key:Space', 'pad:button2', 'pad:button7'];
    expect((['keyboard', 'xbox', 'ps', 'switch'] as const).map((d) => buttonName(jump, d))).toEqual(['Space', 'X', '□', 'Y']);
    expect(buttonName(['key:Escape', 'pad:button9'], 'keyboard')).toBe('Esc');
    expect(buttonName(['key:Escape', 'pad:button9'], 'ps')).toBe('Options');
    expect(buttonName(['key:KeyA', 'pad:axis0-'], 'xbox')).toBe('Left stick');
    expect(buttonName(['pad:axis3+'], 'xbox')).toBe('Right stick');
    expect(buttonName(['key:ArrowUp', 'pad:button12'], 'xbox')).toBe('D-pad');
    expect(buttonName(['key:KeyA'], 'xbox')).toBe('');
  });

  it('follows what the player touched last: keys, mouse, or either of two pads', () => {
    const [xbox, sony] = [pad('Xbox Wireless Controller'), pad('DualSense Wireless Controller')];
    const { input, fire } = source([xbox, sony]);
    input.read();
    expect(input.device).toBe('keyboard');
    press(sony, 0, true);
    input.read();
    expect([input.device, input.padKind()]).toEqual(['pad', 'ps']);
    press(sony, 0, false);
    press(xbox, 0, true);
    input.read();
    expect(input.padKind()).toBe('xbox');
    press(xbox, 0, false);
    fire('keydown', { code: 'KeyW' });
    expect(input.device).toBe('keyboard');
    press(xbox, 0, true);
    input.read();
    press(xbox, 0, false);
    fire('mousemove', { clientX: 1, clientY: 1, movementX: 1, movementY: 1 }); // a knock of the desk
    expect(input.device).toBe('pad');
    fire('mousemove', { clientX: 9, clientY: 9, movementX: 8, movementY: 0 });
    expect(input.device).toBe('keyboard');
  });

  it('shakes the pad in use, and nothing while the keys are used', () => {
    const shakes: unknown[] = [];
    const p = pad('Xbox', shakes);
    const { input } = source([p]);
    input.rumble(1, 1);
    expect(shakes).toEqual([]);
    press(p, 0, true);
    input.read();
    input.rumble(3, 0.5);
    expect(shakes).toEqual([{ kind: 'dual-rumble', duration: 500, strongMagnitude: 1, weakMagnitude: 0.7 }]);
    // a pad that cannot shake is no problem
    p.vibrationActuator = undefined;
    expect(() => input.rumble(1, 1)).not.toThrow();
  });
});
