# Robot Battle Maze

A 1v1 game where players design a robot's behavior and loadout, then watch it fight in a maze.
This repo holds milestones 1 and 2: the deterministic match simulation, a 2D match viewer, and the behavior graph editor with local practice fights.

## Layout

- `packages/sim` - the simulation core. Plain TypeScript, no runtime dependencies, integer math only.
  - `src/sim.ts` - `runMatch(input)`: the five-phase tick loop
  - `src/perception.ts` - Unaware / Reacting / Aware state machine (reaction time)
  - `src/grid.ts` - line of sight and path finding
  - `src/trig.ts`, `src/sintable.ts` - integer angle math on a fixed sine table
  - `src/brains.ts` - the M1 test brains (Hunter, Camper, Duelist), also offered as bots
  - `src/graph.ts` - behavior graphs (M2): node catalog, validation, node budget, compile to a brain, starter templates
  - `src/maps.ts` - the 21 x 21 M1 map
  - `test/` - acceptance tests from spec section 12.11, plus unit tests
- `packages/client` - the web client (Phaser + Vite). Build screen (graph editor) and Fight screen (match viewer).
  - `src/editor.ts` - the touch-first graph editor
  - `src/model.ts` - edit operations on a graph (insert, move, delete, duplicate)
  - `src/store.ts` - builds saved in this browser
  - `src/scene.ts` - the Phaser scene: maze, robots, HP bars, shot flashes, vision cones tinted by perception state, fog view
  - `src/main.ts` - page wiring: screens, playback controls, event list, stats form
- `scripts/demo.ts` - runs Hunter vs Camper and prints the event log
- `scripts/hashes.ts` - prints match hashes for a fixed set of bot matchups; run before and after a sim change to prove results did not move
- `scripts/gen-map.mjs` - generates a symmetric maze (`node scripts/gen-map.mjs <seed>`)

## Commands

```
npm install
npm test          # all tests (the 1,000-run determinism test takes about 20 seconds)
npm run typecheck
npm run demo
npm run dev       # viewer at http://localhost:5173
npm run build     # static viewer in packages/client/dist
```

## Behavior graphs (M2)

A brain is a tree evaluated from the root 20 times a second; the first action reached is what the robot does.

| Kind | Nodes |
| --- | --- |
| Conditions (8) | enemy visible, enemy within N tiles, my HP below N%, enemy HP below N%, gun ready, took damage, lost sight within N s, match time over N s |
| Logic (3) | Priority (first step that applies), If not, If / else |
| Actions (8) | Fire, Charge, Chase, Retreat, Explore, Turn to hit, Sweep, Hold |

A condition node ("If ...") runs the steps inside it when it holds, otherwise evaluation moves on to the next step.
Every node, the root included, counts toward the Processor budget: 8 at base, up to 40.
The editor blocks a fight while any condition is empty, a value is out of range or the budget is exceeded,
and warns about steps that can never run and about a root with no fallback action.

Charge and Retreat are new in M2. "Gun ready" is true while the gun is ready or winding up, so
"If gun ready → Fire" never cancels its own shot. These changes leave every M1 result unchanged (checked with `scripts/hashes.ts`).

Builds are saved in the browser's local storage until accounts arrive in M4.

## Editor controls

- Tap "+ Add step" to add a node. A new condition opens the palette again to add a step inside it.
- Tap a node to edit it: switch If / If not / If-else, change the condition or action, change its value, move, duplicate or delete.
- Drag the grip on the left of a node to move it, with everything inside it.
- Fold sections with the arrow, or "Fold all". Undo reverts the last change.
- Pick an opponent (a bot, a saved build, or a mirror match) and press Fight.

## Viewer controls

- Space plays and pauses. Left and right arrows step one tick (hold Shift for one second).
- Click an event to jump to it.
- "What A knows" / "What B knows" shows only the tiles that robot has seen, and hides the enemy unless that robot is Aware.
- The Robots tab edits each robot's brain and stats in player units (ms, tiles, degrees) and re-runs the match.
- Vision cones are grey while Unaware, yellow while Reacting and red while Aware.

The result line shows the match `stateHash`. The default match (Hunter vs Camper, seed 1) gives the same hash in the
browser as `npm run demo` does in Node, which is the browser half of the determinism check in spec 12.11.

## Not built yet

Upgrades and levels (M3), accounts, ranked matches and the replay graph trace (M4).
