# Robot Battle Maze

A 1v1 game where players design a robot's behavior and loadout, then watch it fight in a maze.
This repo currently holds milestone 1: the deterministic match simulation.

## Layout

- `packages/sim` - the simulation core. Plain TypeScript, no runtime dependencies, integer math only.
  - `src/sim.ts` - `runMatch(input)`: the five-phase tick loop
  - `src/perception.ts` - Unaware / Reacting / Aware state machine (reaction time)
  - `src/grid.ts` - line of sight and path finding
  - `src/trig.ts`, `src/sintable.ts` - integer angle math on a fixed sine table
  - `src/brains.ts` - the M1 test brains (Hunter, Camper, Duelist)
  - `src/maps.ts` - the 21 x 21 M1 map
  - `test/` - acceptance tests from spec section 12.11, plus unit tests
- `scripts/demo.ts` - runs Hunter vs Camper and prints the event log
- `scripts/gen-map.mjs` - generates a symmetric maze (`node scripts/gen-map.mjs <seed>`)

## Commands

```
npm install
npm test          # all tests (the 1,000-run determinism test takes about 20 seconds)
npm run typecheck
npm run demo
```

## Not built yet

The Phaser viewer (`packages/client`), the node graph editor, and the server.
