# The Code window

For when the no-code tools are not enough. Open it with the **Code** button at the top (or Ctrl+3). The Play, Pause, Step and Stop buttons stay in reach, so you can write, play and fix without leaving.

## Scripts are behaviours

A script is one file in your project: `assets/scripts/<Name>.script.ts`. Make one with **Make a script** (pick a starting point: empty, "Turn on the spot", "Say hello when the player is near", "Follow the player").

```ts
export default defineScript({
  name: 'Spinner',
  description: 'Turns to face the next direction every so often.',
  settings: { everySeconds: { value: 0.5, label: 'Turn every (seconds)', min: 0.1 }, clockwise: true },
  start(me, game) { /* once, when the object appears */ },
  update(me, game) { /* every update, 60 times a second */ },
  onEvent(type, data, me, game) { /* an event arrived */ },
});
```

Once it compiles, it shows up in the Inspector's **Behaviours -> Add** list (as `script_Spinner`, under "Scripts"). From then on it is an ordinary behaviour: its settings become Inspector fields, its signal inputs and outputs can be wired, and prefabs can include it.

## Sharing code

Save a helper such as `math.ts` beside the scripts in `assets/scripts`. It can export ordinary TypeScript functions. A behaviour can also export named helpers alongside its default definition.

```ts
// math.ts
export const double = (n: number) => n * 2;

// Score.script.ts
import { double } from './math';
export default defineScript({
  start(me, game) {
    game.ui.open('Status');
    game.ui.setText('score', String(double(10)));
    game.camera.focus(me);
    game.camera.zoom(1.25);
    game.audio.play('bell', 0.6);
    game.particles.burst('hit', me.x, me.y);
  },
});
```

Use static relative imports such as `./math`, `./math.ts` or `./Score.script`. Keep files in that one directory and avoid circular dependencies. The editor checks types before loading a revision and keeps the last working behaviours if a reload fails. Fix the errors in Problems before exporting. Each module runs once per loaded revision, and `start` runs once per object on its first tick.

Use the widget ID with `game.ui.setText`. Pass `null` to restore its normal text binding. `game.ui.worldToScreen(me, 1.5)` gives the screen position above an object when a camera is available. Use `me.setSprite('ship', 'fly')` to change the sprite and clip, or `me.mesh3d({ material: { color: 0xffcc00 } })` and `me.animate('walk')` for an imported model.

## Everything the no-code layer can do

`game.do('Action name', {...})` and `game.test('Condition name', {...})` run any event-sheet action or condition, so nothing is only possible in rows. `game.find` / `game.findAll` look objects up by name, tag or `picked`; `me` is the object the script is on (position, facing, tags, state, `walkTo`, `lookAt`, `distanceTo`, signals...); `game.player`, `game.vars`, `game.say(...)`, `game.dt`. Press **Ctrl+Space** in the editor: every function is described as you type, and a wrong name or type is underlined with a plain explanation.

**Remembered from one play to the next:** `game.keep('best', 12)` writes a value down at once and `game.kept.best` reads it back, after a restart and after the game was closed. Use it for records, coins and what was unlocked; it is separate from the saved games (in the project's `saves` folder while you play in the editor, with the player's saves in an exported game). `game.today` is the player's date, like `2026-12-31`, for a daily challenge. Tests and the Playbot start with nothing kept and no date.

**The look of a 3D scene:** `game.look3d({ sunIntensity: 0.6, volumetricFog: { density: 0.03 } })` lays changes over the scene's 3D World Environment while the game runs, `game.look3d(null)` takes them off. `lighthouse-keeper` makes its fog, gale and moonless nights this way.

**Convert to code:** the Events panel has a *Convert to code* button. It writes the scene's event sheet as a script (using `game.test`/`game.do`), behaving the same as the rows.

## Playing with scripts

* Edits are saved a moment after you stop typing and recompiled at once. **While the game is running, the new code takes over immediately** (object state such as `me.state` is kept).
* A mistake in a script is listed under **Problems** with its line, and underlined in the editor. When a script fails while the game runs, the game pauses and the Problems panel shows the usual friendly error report (with the object, a snapshot and Go to) that says which script, which line and which function (`update`, `start`...) failed.
* Objects that use a script which no longer exists get an error in the scene's Problems list.
* `console.log(...)` writes to the Console list below the editor.

## Breakpoints and the watch window

Click beside a line number to set a breakpoint (a red dot). When the game reaches that line it pauses after the current step and the line is highlighted; **Resume**, **Step** (one frame) and **Stop** are in the bar above the code. The **Watch** list shows live values of any expression using `me` and `game` (for a breakpoint, the script's own object; otherwise the selected object or the player). Add your own, like `game.vars.coins`.

Breakpoints only work on the first line of a statement; ones that cannot be placed are reported in the Console.

## How it works (short)

TypeScript is compiled in the editor with the `typescript` package (loaded the first time a script exists), source maps map errors back to your lines, and each script runs as an ES module. Details and the trade-offs are in `DECISIONS.md` (D015) and `KNOWN_ISSUES.md`.
