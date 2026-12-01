# Robot Battle Maze

A 1v1 game where players design a robot's behavior and loadout, then watch it fight in a maze.
This repo holds milestones 1 to 4: the deterministic match simulation, a 2D match viewer, the behavior graph editor, upgrades and levels, and the online layer: accounts, async ranked matches against other players' builds, ratings and replays with a graph trace.

## Layout

- `packages/sim` - the simulation core. Plain TypeScript, no runtime dependencies, integer math only.
  - `src/sim.ts` - `runMatch(input)`: the five-phase tick loop
  - `src/perception.ts` - Unaware / Reacting / Aware state machine (reaction time)
  - `src/grid.ts` - line of sight and path finding
  - `src/trig.ts`, `src/sintable.ts` - integer angle math on a fixed sine table
  - `src/brains.ts` - the M1 test brains (Hunter, Camper, Duelist), also offered as bots
  - `src/graph.ts` - behavior graphs (M2): node catalog, validation, node budget, compile to a brain, starter templates
  - `src/progression.ts` - upgrades and levels (M3): stat and gun tiers, costs, power budget, XP, rewards, unlocks, challenge bots
  - `src/record.ts` - match records (M4): two frozen robot snapshots + seed, run the same way on server and client
  - `src/maps.ts` - the 21 x 21 M1 map
  - `test/` - acceptance tests from spec section 12.11, plus unit tests
- `packages/client` - the web client (Phaser + Vite). Build screen (graph editor) and Fight screen (match viewer).
  - `src/editor.ts` - the touch-first graph editor
  - `src/garage.ts` - the Garage: upgrades, guns, equipment, challenges
  - `src/ranked.ts` - the Ranked screen: find a match, your matches, leaderboard
  - `src/trace.ts` - the replay graph trace
  - `src/api.ts` - calls to the server
  - `src/model.ts` - edit operations on a graph (insert, move, delete, duplicate)
  - `src/store.ts` - the draft build kept in this browser
- `packages/server` - the Node.js server (Hono): accounts, the robot and builds, challenges, ranked, replays
  - `src/app.ts` - HTTP routes; `src/game.ts` - matchmaking, Elo, rewards; `src/auth.ts` - accounts and sessions
  - `src/db.ts` - PostgreSQL schema, and the PGlite / pg drivers
  - `src/scene.ts` - the Phaser scene: maze, robots, HP bars, shot flashes, vision cones tinted by perception state, fog view
  - `src/main.ts` - page wiring: screens, playback controls, event list, stats form
- `scripts/demo.ts` - runs Hunter vs Camper and prints the event log
- `scripts/hashes.ts` - prints match hashes for a fixed set of bot matchups; run before and after a sim change to prove results did not move
- `scripts/balance.ts` - `npm run balance`: each challenge bot against several typical player builds of its level
- `scripts/gen-map.mjs` - generates a symmetric maze (`node scripts/gen-map.mjs <seed>`)

## Commands

```
npm install
npm test          # all tests (the 1,000-run determinism test takes about 20 seconds)
npm run typecheck
npm run demo
npm run dev       # server and client; open http://localhost:5173
npm run build     # static client in packages/client/dist
npm start         # build, then serve the client and API together on http://localhost:8787
```

`npm run dev` needs no database install: the server uses PGlite, a PostgreSQL engine that runs inside Node,
and keeps its data in `data/pglite` (delete that folder to start over).
On a phone on the same Wi-Fi, open the Network address Vite prints.

## Online (M4)

Everything that pays rewards or changes a rating runs on the server, from the build the player sends. The client
never reports a result. Every server match is stored as a record (simulation version, seed, map, spawn side and a
frozen snapshot of both robots: brain, loadout, level), so a replay is the client running the same record again. The
Fight screen says "Replay verified" when its `stateHash` matches the server's.

| | |
| --- | --- |
| Accounts | Username and password. Passwords hashed with scrypt; sessions are random tokens in an HttpOnly, SameSite=Lax cookie, stored only as hashes. Sign-in and sign-up are rate limited per IP |
| Robot and builds | The robot (level, credits, upgrades) and saved builds live on the server. Garage changes are applied by the server with the same rules. The build being edited stays in the browser. Builds saved in the browser before M4 are uploaded once at sign-up or sign-in |
| Ranked (async) | "Find a match" locks your current build as a snapshot and fights the latest locked build of another player within 3 levels, closest in rating (band 100, widening to 200, 400, 800, then anyone). Your snapshot becomes your defense: others fight it while you are away, and you see those matches too. Defenders get the rating change, not XP or credits |
| House bots | One per challenge bot, defending in ranked so a new server is never empty. They only meet players within 1 level |
| Rating | Elo, K = 32, starting at 1000. Both sides move |
| Rewards | As for challenges, plus 100 credits for the first win of each UTC day |
| Replays | Public by their unguessable id, so a link (`#match=<id>`) can be shared. The Trace tab shows each robot's graph with the path in control highlighted as the replay plays, each node's share of the match, damage dealt and taken, shots hit, time Aware and time blind (the enemy is Aware of you and you are not) |

Changing match rules means bumping `SIM_VERSION` (now 0.4.0); records made on another version cannot be replayed.

### Running it for other people

`npm start` serves the built client and the API from one process. Settings are environment variables:

| Variable | Meaning |
| --- | --- |
| `PORT` | Port (default 8787) |
| `DATABASE_URL` | PostgreSQL connection string. Without it, PGlite stores data in `DATA_DIR` |
| `DATA_DIR` | PGlite data folder (default `data/pglite`). Fine for one small server; use PostgreSQL for anything shared |
| `SECURE_COOKIES=1` | Set when the site is served over HTTPS |
| `TRUST_PROXY=1` | Set behind a reverse proxy that sets `X-Forwarded-For`, so rate limits see real client addresses |

The schema is created and upgraded automatically at start. Rate limits are kept in memory, so run one server process.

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

## Upgrades and progression (M3)

The app has three screens: **Build** (the brain), **Garage** (the robot) and **Fight** (the replay).

| | Rule |
| --- | --- |
| Stats | Reaction time, sensor range, field of view, move speed, turn speed, hull, armor, Processor. 6 to 10 tiers each, every tier gaining less than the last |
| Cost | Tier *n* costs 25·n·(n+1) credits and uses *n* power (so a track at tier *n* uses 1 + 2 + … + n power) |
| Power | 9 per level. Caps the upgrades in use at once, so no robot can max everything |
| Refunds | Any tier, keeping a 10% fee |
| Guns | Blaster (start), Scatter and Pulse (level 3, 300 credits). Each has 3 or 4 upgrade tracks; they use power only while the gun is equipped |
| Equipment | Shield and Repair kit (250 credits). One slot from level 3, two from level 8 |
| Unlocks | Level 5: HP-threshold condition nodes, Processor up to 14 nodes |
| Levels | 1 to 10; level *n* needs 100·n XP |
| Rewards | Challenges only (practice pays nothing). Win: 100 + 10·L XP and 150 + 20·L credits for a level L bot. Draw 60 XP / 80 cr, loss 40 / 50. Half against bots more than 2 levels below |

**Guns.** Blaster: 12 damage, 2 shots/s, never misses in range. Scatter: 5 pellets of 6, 0.8 volleys/s, 3.5 tiles,
each pellet hits for sure within 1 tile and loses 20% per tile after. Pulse: 5 damage, about 6.7 shots/s, 90% accuracy,
overheats after about 4 s of fire and then locks until fully cooled. Armor takes a flat amount off every hit and every
pellet, down to 1, so it hurts Scatter and Pulse most. Accuracy rolls use the match's seeded random generator.

**Equipment.** Shield: blocks shots arriving within 45° of the robot's heading for 2 s, and the robot's own gun cannot
fire while it is up; ready again 15 s after it drops. Repair kit: once per match, 25% of max hull over 5 s. Each adds an
action node and a condition node; the editor greys them out until the module is equipped.

**Challenges.** Run on the server (M4). Ten bots, one per level, with brains from the templates and upgrades worth roughly what a player can
afford at that level. A challenge fight uses a new seed each time and a random spawn side. `npm run balance` shows
which typical builds beat which bot: from level 3 on, no single build beats them all.

Every M1 and M2 result is unchanged: a Blaster fight with no modules runs exactly as before (`scripts/hashes.ts`).

## Editor controls

- Tap "+ Add step" to add a node. A new condition opens the palette again to add a step inside it.
- Tap a node to edit it: switch If / If not / If-else, change the condition or action, change its value, move, duplicate or delete.
- Drag the grip on the left of a node to move it, with everything inside it.
- Fold sections with the arrow, or "Fold all". Undo reverts the last change.
- Pick an opponent (a bot brain, a saved build, or a mirror match) and press Practice. Challenges are in the Garage.

## Viewer controls

- Space plays and pauses. Left and right arrows step one tick (hold Shift for one second).
- Click an event to jump to it.
- "What A knows" / "What B knows" shows only the tiles that robot has seen, and hides the enemy unless that robot is Aware.
- The Robots tab picks each robot's brain and loadout (your robot, a base robot, or any challenge bot's) and re-runs the match as practice.
- The result stays hidden until the replay reaches the end. Events appear as they happen.
- Vision cones are grey while Unaware, yellow while Reacting and red while Aware.

The result line shows the match `stateHash`. The default match (Hunter vs Camper, seed 1) gives the same hash in the
browser as `npm run demo` does in Node, which is the browser half of the determinism check in spec 12.11.

## Not built yet

Live duels, friend challenges, tournaments and seasons. Mines, audio sensor, radar, stealth treads, the Rail and
Launcher guns, and levels above 10. More mazes, the isometric art pass, the onboarding tutorial and the balance pass (M5).
Password reset and account deletion.
