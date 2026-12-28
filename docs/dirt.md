# Dynamic dirt

A vehicle, character or prop can get dusty and muddy while the game runs, and be washed clean again. It is one value per object,
**how dirty** it is, from 0 (clean) to 1 (caked). The model itself is made clean; it carries a **dirt mask** that says where dirt
lands, and the engine blends dust and mud over those places as the value rises.

At 0 the picture is exactly the clean model's, and an object without the Dirt part is never touched.

## In the editor

Select a 3D object, then **Inspector -> + Add 3D Component -> Dirt**.

| Field | What it does |
| --- | --- |
| How dirty | The value now. Type it to see the model at any level. |
| Gets dirty on sand, dirt and mud | Moving over loose ground raises the value. |
| Washes off in water and rain | Water takes 4 seconds from caked to clean, rain 20. Nothing builds up while it washes. |
| Metres of driving to get filthy | On a dirt road at a steady pace. Sand is a little slower, mud 2.5 times faster, and speed throws up more. |
| Splash pattern | Any number above 0 moves the splashes about, so two copies of one model don't match. |
| Dust colour, Mud colour | What is blended on. |

Put the part on the vehicle: its value also covers the models of objects parented to it.

## What counts as ground

Movement counts from a crawl (about 1 km/h) up. A vehicle is judged by the ground under each of its wheels that is touching, so it
gets muddy or washed by what its wheels are in, however high its body rides; anything else by what is under its collider.

- A 3D terrain whose **surface** is *sand* or *dirt*, while the object is on it (not in the air).
- A solid object, or a trigger volume, with the tag `mud`, `dirt`, `sand` or `water`, or whose material surface is sand or dirt.
  A collider is what gives it its size. This is how a scene has mud.
- The scene's water, below its level.
- Rain, from the scene's environment or turned on by a script with `game.look3d({ rain: { enabled: true } })`.

## From a script

```ts
export default defineScript({
  name: 'CarWash',
  update(me, game) {
    if (game.player && me.distanceTo(game.player) < 2) game.player.dirt = Math.max(0, game.player.dirt - game.dt / 2);
  },
});
```

`dirt` reads 0 for an object without the part; setting it adds the part.

## Saved games

The player's dirt is saved, as is the dirt of every object tagged `persistent`. Going to another scene starts the player clean.

## Making a mask

A model needs a mask for dirt to show. In a [modelling script](asset-tools.md):

```python
import tw_dirt
# wheels: (how far forward, centre height, radius) of each axle, so mud is thrown behind them
tw_dirt.bake([body, wheel_fl, wheel_fr, wheel_rl, wheel_rr], seed=7, wheels=[(1.3, 0.33, 0.33), (-1.25, 0.33, 0.33)])
```

The model the run exports gets the masks by itself. For a GLB the script writes itself, such as a lower level of detail, keep
what `bake` returns and call `tw_dirt.embed(path, masks)`. Objects whose names start with `wheel` are dirtied all the way round.
Every material needs UVs that don't overlap (an object with none is unwrapped). The same seed gives the same splashes.

The mask is an ordinary picture inside the GLB, named by `material.extras.tilewrightDirt = { "version": 1, "mask": <texture> }`,
so any tool can make one: red is how much dust settles, green how readily mud clots, blue the tone and height of the clots.

## Limits

- glTF/GLB models only; the built-in shapes have no mask.
- The mask is in the model's UVs, so parts that share UVs (a mirrored half) get the same splashes.
- Wet mud does not drip or dry, and dirt leaves no tracks on the ground.
