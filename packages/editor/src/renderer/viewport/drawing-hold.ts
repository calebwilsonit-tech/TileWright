/**
 * Long work that needs the processor (making a game) stops the editor's 3D drawing meanwhile: the dialog covers the
 * viewport, and without a fast graphics card an animated scene takes most of the machine from the work.
 */
let holds = 0;
let heldSince = 0;
let heldMs = 0;

export const drawingHeld = (): boolean => holds > 0;

/** A monotonic clock for viewport animation and frame pacing that stops during a drawing hold. */
export const drawingTime = (): number => (drawingHeld() ? heldSince : performance.now()) - heldMs;

export async function whileDrawingHeld<T>(work: () => Promise<T>): Promise<T> {
  if (holds++ === 0) heldSince = performance.now();
  try {
    return await work();
  } finally {
    if (--holds === 0) heldMs += performance.now() - heldSince;
  }
}
