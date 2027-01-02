/**
 * Long work that needs the processor (making a game) stops the editor's 3D drawing meanwhile: the dialog covers the
 * viewport, and without a fast graphics card an animated scene takes most of the machine from the work.
 */
let holds = 0;

export const drawingHeld = (): boolean => holds > 0;

export async function whileDrawingHeld<T>(work: () => Promise<T>): Promise<T> {
  holds++;
  try {
    return await work();
  } finally {
    holds--;
  }
}
