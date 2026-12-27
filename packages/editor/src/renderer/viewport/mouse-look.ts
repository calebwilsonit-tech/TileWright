import { C3D, camera3dState, openRole, roleOfScreen, type Camera3D, type Simulation } from '@tilewright/runtime';

/**
 * The mouse in a 3D game, in the editor's Play and in an exported game alike: a click on the picture takes hold of it, moving it turns
 * the camera, and any screen that takes the buttons (a menu) lets go of it so the player can point at things. When the menu closes the
 * mouse goes back to the camera.
 */
export function attachMouseLook(canvas: HTMLCanvasElement, sim: () => Simulation | null): () => void {
  let released = false; // by a menu, so it is taken back when the menu closes
  let ours = false;
  const cam = (): Camera3D | null => {
    for (const e of sim()?.world.all() ?? []) {
      const c = e.get<Camera3D>(C3D.Camera3D);
      if (c?.active) return c;
    }
    return null;
  };
  const inMenu = (): boolean => sim()?.runtime.ui.blocking ?? false;
  const locked = (): boolean => document.pointerLockElement === canvas;
  const lock = (): void => {
    if (!cam()?.mouseLook || inMenu()) return;
    try {
      // (the browser may refuse: it wants a click or a key first, and a moment after Esc. The next click on the picture works.)
      void Promise.resolve(canvas.requestPointerLock?.() as unknown).catch(() => undefined);
    } catch {
      /* the same */
    }
  };
  const down = (e: PointerEvent): void => {
    if (sim() && e.button === 0) lock();
  };
  const move = (e: PointerEvent): void => {
    if (!sim() || !locked()) return;
    camera3dState.pointerLocked = true;
    const c = cam();
    camera3dState.addMouseLook(e.movementX, e.movementY, (c?.mouseSensitivity ?? 0.18) * 0.018, c?.minPitch ?? -70, c?.maxPitch ?? 75);
  };
  const change = (): void => {
    camera3dState.pointerLocked = locked();
    const s = sim();
    // Esc lets go of the mouse and the browser keeps that key press for itself: a camera with `pauseOnRelease` opens Pause as Esc would
    if (!locked() && !ours && s && !inMenu() && cam()?.pauseOnRelease && s.assets.ui.screens.some((x) => roleOfScreen(x) === 'pause')) {
      openRole(s, 'pause');
      released = true;
    }
    ours = false;
  };
  let until = 0;
  let frame = 0;
  let was = false;
  const watch = (): void => {
    frame = requestAnimationFrame(watch);
    const menu = inMenu();
    if (menu && locked()) {
      ours = released = true;
      document.exitPointerLock();
    }
    if (was && !menu && sim()) {
      // back to the game: take the mouse again if a menu took it, or if the player just clicked their way in
      if (released || navigator.userActivation?.isActive) until = performance.now() + 600;
      released = false;
    }
    // (the game may change to the camera that wants it a moment after the menu closed)
    if (menu || locked()) until = 0;
    else if (performance.now() < until && cam()?.mouseLook) {
      until = 0;
      lock();
    }
    was = menu;
  };
  frame = requestAnimationFrame(watch);
  canvas.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  document.addEventListener('pointerlockchange', change);
  return () => {
    cancelAnimationFrame(frame);
    canvas.removeEventListener('pointerdown', down);
    window.removeEventListener('pointermove', move);
    document.removeEventListener('pointerlockchange', change);
  };
}
