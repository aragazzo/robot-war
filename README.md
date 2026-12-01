# Robot Battle Maze

A 1v1 game where players design a robot's behavior and loadout, then watch it fight in a maze.
This repo currently holds milestone 1: the deterministic match simulation and a 2D match viewer.

## Layout

- `packages/sim` - the simulation core. Plain TypeScript, no runtime dependencies, integer math only.
  - `src/sim.ts` - `runMatch(input)`: the five-phase tick loop
  - `src/perception.ts` - Unaware / Reacting / Aware state machine (reaction time)
  - `src/grid.ts` - line of sight and path finding
  - `src/trig.ts`, `src/sintable.ts` - integer angle math on a fixed sine table
  - `src/brains.ts` - the M1 test brains (Hunter, Camper, Duelist)
  - `src/maps.ts` - the 21 x 21 M1 map
  - `test/` - acceptance tests from spec section 12.11, plus unit tests
- `packages/client` - the M1 match viewer (Phaser + Vite). Runs the sim in the browser and plays the result.
  - `src/scene.ts` - the Phaser scene: maze, robots, HP bars, shot flashes, vision cones tinted by perception state, fog view
  - `src/main.ts` - page controls: play / pause, 1x / 2x / 4x, scrub bar, fog toggle, event list, stats form
- `scripts/demo.ts` - runs Hunter vs Camper and prints the event log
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

## Viewer controls

- Space plays and pauses. Left and right arrows step one tick (hold Shift for one second).
- Click an event to jump to it.
- "What A knows" / "What B knows" shows only the tiles that robot has seen, and hides the enemy unless that robot is Aware.
- The Robots tab edits each robot's brain and stats in player units (ms, tiles, degrees) and re-runs the match.
- Vision cones are grey while Unaware, yellow while Reacting and red while Aware.

The result line shows the match `stateHash`. The default match (Hunter vs Camper, seed 1) gives the same hash in the
browser as `npm run demo` does in Node, which is the browser half of the determinism check in spec 12.11.

## Not built yet

The node graph editor (M2), upgrades (M3), and the server (M4).
