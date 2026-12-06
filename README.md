# Robot Battle Maze

A 1v1 game where players design a robot's behavior and loadout, then watch it fight in a maze.
This repo holds milestones 1 to 5: the deterministic match simulation, the match viewer (isometric and 2D), the behavior graph editor, upgrades and levels, the online layer (accounts, async ranked matches against other players' builds, ratings, replays with a graph trace), and the closed-test pass: five battle maps, the shrinking maze, a balance harness and passes, and an onboarding tour.

For the game itself (rules, numbers, maps, modes) in one place, see [docs/GAME.md](docs/GAME.md).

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
  - `src/maps.ts` - the five battle maps, map checks and metrics (and the M1 maze the spec tests use)
  - `test/` - acceptance tests from spec section 12.11, plus unit tests
- `packages/client` - the web client (Phaser + Vite). Build screen (graph editor) and Fight screen (match viewer).
  - `src/editor.ts` - the touch-first graph editor
  - `src/garage.ts` - the Garage: upgrades, guns, equipment, challenges
  - `src/ranked.ts` - the Ranked screen: find a match, your matches, leaderboard
  - `src/trace.ts` - the replay graph trace
  - `src/tutorial.ts` - the first-run guided tour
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
- `scripts/harness.ts` - the balance harness (see below)
- `scripts/strategy.ts` - fight length, comebacks, and whether a hit-and-run brain beats a plain Hunter, per gun
- `scripts/balance.ts` - `npm run balance`: each challenge bot against several typical player builds of its level, on every maze
- `scripts/battlemaps.ts` - the battle map designs, built from features; prints each map with its checks, metrics and cover (`rows` prints them for `maps.ts`)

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
| Conditions (9) | enemy visible, enemy within N tiles, my HP below N%, enemy HP below N%, gun ready, took damage, lost sight within N s, match time over N s, in the open |
| Logic (3) | Priority (first step that applies), If not, If / else |
| Actions (9) | Fire, Charge, Chase, Retreat, Watch, Explore, Turn to hit, Sweep, Hold |

A condition node ("If ...") runs the steps inside it when it holds, otherwise evaluation moves on to the next step.
Every node, the root included, counts toward the Processor budget: 8 at base, up to 40.
The editor blocks a fight while any condition is empty, a value is out of range or the budget is exceeded,
and warns about steps that can never run and about a root with no fallback action.

Charge and Retreat are new in M2; Watch and "in the open" came with the slower guns (see Closed test). "Gun ready" means
the gun can fire within half a second: not overheated, and not early in a cooldown. (Equipment adds its own nodes, M3.)

Builds are saved in the browser's local storage until accounts arrive in M4.

## Upgrades and progression (M3)

The app has three screens: **Build** (the brain), **Garage** (the robot) and **Fight** (the replay).

| | Rule |
| --- | --- |
| Stats | Reaction time, sensor range, field of view, move speed, turn speed, hull, armor, Processor. 6 to 10 tiers each, every tier gaining less than the last |
| Cost | Tier *n* costs 25·n·(n+1) credits and uses *n* × weight power. Weight is 1, except hull 3 and armor 8 (M5 balance pass) |
| Power | 9 per level. Caps the upgrades in use at once, so no robot can max everything |
| Refunds | Any tier, keeping a 10% fee |
| Guns | Blaster (start), Scatter and Pulse (level 3, 300 credits). Each has 3 or 4 upgrade tracks; they use power only while the gun is equipped |
| Equipment | Shield and Repair kit (250 credits). One slot from level 3, two from level 8 |
| Unlocks | Level 5: HP-threshold condition nodes, Processor up to 14 nodes |
| Levels | 1 to 10; level *n* needs 100·n XP |
| Rewards | Challenges only (practice pays nothing). Win: 100 + 10·L XP and 150 + 20·L credits for a level L bot. Draw 60 XP / 80 cr, loss 40 / 50. Half against bots more than 2 levels below |

**Guns** (slowed down after M5, see "Slower guns and tactics", and retuned for the open battle maps). Blaster: 20 damage
every 2 s (0.2 s wind-up), 5 tiles, sure to hit within 1 tile and 4% less likely per tile after. Scatter: a volley of
5 pellets of 8 every 3.6 s (0.3 s wind-up), 4 tiles, each pellet sure to hit within 1 tile and 12% less likely per
tile after. Pulse: 6 damage twice a second, 85% accuracy, armor-piercing; overheats after about 16 s of fire and then
locks for 5 s. Armor takes a flat amount off every hit and
every pellet, but never more than half of it, so it hurts the Scatter most and the Pulse not at all. Accuracy rolls use
the match's seeded random generator.

**Equipment.** Shield: blocks shots arriving within 45° of the robot's heading for 2 s, and the robot's own gun cannot
fire while it is up; ready again 15 s after it drops. Repair kit: once per match, 20% of max hull over 8 s. Each adds an
action node and a condition node; the editor greys them out until the module is equipped.

**Challenges.** Run on the server (M4). Ten bots, one per level, with brains from the templates and upgrades worth roughly what a player can
afford at that level. A challenge fight uses a new seed each time and a random spawn side. `npm run balance` shows
which typical builds beat which bot: from level 3 on, no single build beats them all.

## Closed test (M5)

**Mazes.** M5 shipped five 21 x 21 mazes (Switchback, the M1 maze, plus Crossroads, Chambers, Courtyard and Long Halls).
They were replaced afterwards by battle maps; see "Battle maps" below. The balance notes in this section were measured
on the mazes. `mapProblems` checks every map in the pool: walled border, rotational symmetry, all floor connected,
mirrored spawns, and a floor centre tile (otherwise robots on mirrored routes could never see each other). Server
matches pick the map and spawn side from the seed.

**Rule changes** (first balance pass, `SIM_VERSION` 0.5.0):

- *Shrinking maze* (spec 3): from 2:00 the outer ring burns, then one more ring every 10 s, leaving a 7 x 7 core at 2:50.
  Burning ground costs 2 HP per second; armor and shields do not help. Explore steers clear of rings that burn within
  5 s and heads for the core once there is nothing left to see. Sweep and Hold stay put, so campers have to leave on
  their own (the Camper template now does at 1:50, with "If match time over 110 s → Explore").
- *Explore looks, not just maps*: when every tile is known, it still visits tiles that were known only from a
  neighbour's sides and never seen, so a robot waiting in a dead end gets found.
- *Fair spawns*: path ties break in the same order turned 180° for the far spawn, so mirrored robots take mirrored
  routes. Before, the first spawn won 42-64% depending on the maze; now 50%. (The second pass draws that order from the
  seed; see below.)
- *Armor* never takes off more than half a hit.

**Balance harness** (spec 9). `npx tsx scripts/harness.ts <level> <opponents per build>` builds every brain x gun x
equipment x stat focus at a level, with the same power to spend, plays each against random opponents on every maze from
both spawn sides, and reports win rates by gun, brain, equipment, stat focus and maze, spawn advantage, draws, and
loadouts far above their brain's average. It takes a few minutes; bundling it first
(`npx esbuild scripts/harness.ts --bundle --platform=node --format=esm --outfile=harness.mjs`) makes it about twice as fast.

What the first pass found and changed:

| Finding | Change |
| --- | --- |
| Draws on 23-44% of matches, up to 44% on open mazes | Shrinking maze; explore unseen tiles. Draws now 3-12% at level 6 |
| First spawn won 42-64% | Mirrored tie-breaks. Now 49-51% on every maze |
| At equal power, hull alone won 93% and armor 88%; other stats 28-41% | Hull +3-4 HP a tier (max 130) at 3x power; armor max 3 at 8x power; first reaction tier saves 100 ms. Stat focuses at level 6 now 44-56% |
| Scatter was the weakest gun (37-42%) | 7 damage per pellet, faster cooldown, 4-tile range, less spread |
| Campers burned in their corners | Camper template leaves at 1:50 |

### Second balance pass

The harness now also prints matchup tables (gun vs gun, gun vs the opponent's stat focus, focus vs focus) and which
maze and brain pairs draw, which is what pointed at each fix below. Rule changes (`SIM_VERSION` 0.6.0; replays recorded
under 0.5.0 or earlier no longer play):

- *Seeded tie-breaks*: each robot's path tie-break order is drawn from the match seed (turned 180° for the far spawn).
  Fair on average, and two robots with the same movement no longer follow exactly mirrored routes, which had kept
  some pairs from ever meeting.
- *Explore ends at the centre*: with nothing left to see, Explore heads for the centre tile before sweeping. On
  Courtyard, robots that had finished exploring used to sweep in opposite corners of the safe core, out of sensor range.
- *Retreat avoids fire*: it prefers cover that is not burning or about to.
- *Armor-piercing Pulse*: armor does not reduce Pulse hits; Pulse accuracy 85% (was 90%).

Template and challenge changes: the Survivor template retreats only when losing (my HP below 30% and the enemy's not
below 40%); before, it turned away from even fights and lost them (9 nodes, needs level 5). Brawler (level 3) keeps
only its speed upgrades, Guardian (level 5) gets its damage upgrades back, Survivor (level 6) upgrades Pulse damage and
accuracy instead of cooling, which never mattered.

| | Before | After |
| --- | --- | --- |
| Draws, level 10 | 3.5-23.4% (Courtyard 23.4%) | 2.9-6.2% |
| Brains (template averages), level 6 / 10 | 32-65% / 31-58% | 47-54% / 48-55% |
| Guns, level 6 (Pulse / Scatter / Blaster) | 53 / 47 / 50% | 53 / 51 / 45% |
| Guns, level 10 | 43 / 54 / 53% | 47 / 52 / 52% |
| Pulse against defense-focused builds, level 10 | 24% | 55% |
| Stat focuses (offense / defense / mobility), level 10 | 47 / 58 / 45% | 54 / 52 / 45% |
| First spawn wins | 49-51% | 48-50% |

Tried and dropped: capping armor at a third of a hit instead of half (no effect at the damage values robots actually
use), Pulse overheating sooner (fights end before it overheats), Blaster range 7 tiles (no help at level 6, and it made
long-range Campers 76-80% at level 10).

The challenge ladder (`npm run balance`, 10 fights per cell): every bot is beaten by some typical builds and beats
others, and which builds work changes from bot to bot.

Still open: the Blaster trails at level 6 (45%), losing to opponents who spend on reaction and sight; a Camper with a
Blaster, shield and sight upgrades reaches 75-80% at level 10; the weakest stat focus is defense at level 6 and
mobility at level 10 (45% each).

### Slower guns and tactics

Fights used to be "find the other tank, then shoot until it dies": about 4 seconds from the first hit to the kill, the
robot that hit first almost always won, and playing smart was punished. Slowing the guns alone made fights longer but
not smarter, because the robots could not use the time: a tank must face the way it drives, so ducking into cover meant
turning its back for a second and a half, and "enemy visible" switched off as soon as it turned, so it dithered in the
open. Three changes together fixed that (`SIM_VERSION` 0.7.0):

- *Slower guns*, about 2.5 times less damage per second, each keeping its character (numbers above).
- *Retreat backs away* at half speed when that keeps its front toward the enemy, instead of always turning around.
  All other movement still faces the way it drives (spec 12.4).
- *Watch* (new action): stop and face where the enemy was last seen, so a robot waiting in cover is aimed at the corner.
- *In the open* (new condition): nothing it knows of blocks the line to where the enemy was last seen. Unlike "enemy
  visible", it does not depend on which way the robot is facing.
- *Gun ready* now means "can fire within half a second". Before, the Pulse's short gaps between shots made it flicker.

A new template, **Skirmisher** (12 nodes, level 5), uses them: fire when the gun is ready; while it cools down and
in the open, back into cover; watch the corner; peek again when ready. `scripts/strategy.ts` measures, per gun, the fight
length (first hit to kill), how often the robot that was 15+ HP points behind still won, and how often the Skirmisher
beats a plain Hunter with the same robot:

| | Old guns | Slower guns only | Slower guns + tactics |
| --- | --- | --- | --- |
| Fight length | 2.9-4.0 s | 8.0-8.8 s | 8.1-8.3 s |
| Skirmisher beats Hunter: Blaster / Scatter / Pulse | 5 / 21 / 25% | 8 / 11 / 3% | 49 / 34 / 50% |
| Comebacks (Skirmisher vs Hunter), Blaster | — | — | 31% |
| The new movement and conditions with the old guns: Skirmisher beats Hunter (Blaster) | 8% | | |

The last row is the check that both halves are needed: with fast guns there is no time to use cover.

Harness after the change, levels 6 / 10: guns 47-52% at both levels (Pulse / Blaster / Scatter 52 / 50 / 47% and
48 / 51 / 52%), brains 45-59% with the smarter ones ahead (Medic 55-59%, Skirmisher 52-55%, plain Hunter 46-50%),
draws 1-4%, first spawn 48-51%. Getting there took a few rounds: long fights made the repair kit much stronger (now
20% over 8 s, was 25% over 5 s), Scatter hit-and-run was 73-80% (Scatter 8 per pellet, was 9), and fire rates turned
out to be very sensitive (a Blaster 10% faster went from 45% to 60%). Challenge bots were retuned (Sentinel buys Pulse
damage, Survivor only accuracy, Ambusher is now a Scatter Skirmisher); every bot is beaten by some typical builds and beats
others. Full matches still simulate in 3-17 ms bundled.

Still open: some specific combinations reach 70-78% at a level (for example Scatter Skirmisher with a repair kit, or a
Camper with a Blaster and a shield); defense is the weakest stat focus at level 6 (42%) and the strongest at level 10
(58%); the Survivor brain trails (45-46%).

### Battle maps

The mazes made every match "follow the corridor until you bump into the enemy". The pool is now five 25 x 25 battle
maps built from features with `scripts/battlemaps.ts`: buildings with doorways, solid blocks, walls and fences,
crates, and water. Each is still one half plus its 180-degree twin and passes the same checks.

| Map | Character |
| --- | --- |
| Depot | Two warehouses, container rows and a crate-strewn yard in the middle |
| Crossing | A river splits the map: shoot across it, cross only by three bridges, with cover at the bridge heads |
| Ruins | Broken buildings with walls missing: lots of half-cover, few long sight lines |
| Plaza | An open square ringed by buildings, with alleys round the back |
| Outskirts | Fields with fences, clumps of trees and a farmhouse: long views, scattered cover |

New and changed rules (`SIM_VERSION` 0.8.0):

- *Water* (`~` in map text) blocks movement but not sight or shots.
- *Map size per map*: spawns sit in opposite corners of any size, and the shrinking maze burns from 2:00 to 2:50
  leaving a 7 x 7 core, so a 25 x 25 map has 8 rings.
- *Sensor range 7 tiles* at base (was 5; upgrades reach 10). On open maps robots wandered for a median 68 s before
  first contact; now 43 s. Robots now see each other before they are in gun range.
- *Fire closes in* when the target is out of range, and only pulls the trigger in range. With sight longer than guns,
  two robots used to stand and fire out-of-range shots at each other until the time ran out.
- *Guns retuned for open ground*: on the open maps the Blaster's range and perfect aim won 62-64%. It now reaches 5
  tiles and loses a little accuracy with distance; the Scatter is tighter and reloads faster; the Pulse fires 2 a second.

Map art: the isometric and 2D views draw tiles by shape: solid blocks as tall buildings, wall lines as walls and fences,
single tiles as crates, water as water, the map edge as a low boundary. In the simulation every wall tile is the same.

| | Mazes (last pass) | Battle maps |
| --- | --- | --- |
| Draws | 1-4% | 1-2% |
| Match length (average) | 70-110 s | 60-90 s |
| Comebacks, plain Hunter vs Hunter with Blasters | 0% | 40% |
| Guns, level 6 / level 10 | 47-52% / 48-52% | 48-52% / 46-53% |
| First spawn wins | 48-51% | 49-52% |

Still open: the Medic brain (repair kit used below half hull) is the strongest template at 58-63%; on open maps the
Skirmisher's hit-and-run works with the Scatter and Pulse (44-53% against a Hunter) but not the Blaster (28%); defense is
the weakest stat focus at level 6 (42%) and the strongest at level 10 (57%). Clumps of trees are drawn as small
buildings, since the art reads shapes and both are 2 x 2 blocks.

### Isometric view and tour

**Match view.** Two cameras ("Camera" toggle) over the same art: isometric, and top-down with a little height, the
default on phones. Each map has its own look, read from the shapes on it: Depot has asphalt, metal warehouses, coloured
shipping containers and an office block; Crossing has grass, brick houses and a river with plank bridges; Ruins has
ragged stone on bare earth; Plaza has paving and town houses with lit windows; Outskirts has fields, hedges, barns,
hay bales and copses of trees. Robots are tracked battle bots in their team colour, hidden by buildings in front of them: rolling treads under
fenders, a round head with a glowing visor (pale, amber or red as it goes from unaware to reacting to aware), an
antenna, a ring of team light on the ground, and a gun shaped by the weapon (the Blaster's long barrel with a muzzle
brake, the Scatter's twin barrels, the Pulse's coils that redden with heat). Armor shows as steel side plates. Effects: muzzle flashes, bolts that travel, impact sparks, shield walls,
repair sparkles, smoke from hurt robots and overheated guns, an explosion and a wreck, flames on burning ground,
ripples on water, and a "?" then "!" over a robot as it spots the enemy and becomes Aware.
All art is drawn in code in `packages/client/src/scene.ts` (no image files), so a bought tile and robot pack can
replace it there. The ground and blocks are drawn once and only redrawn when the fog view reveals more.

**Onboarding tour.** New players get an 11-step tour: the brain, conditions, the Processor budget, a practice fight
(pressing Practice themselves), the vision cones, the Trace tab, the Garage, a first challenge against the Rookie Camper,
and Ranked. Skippable at every step; "Tour" in the account bar replays it.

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
- The Practice tab picks each robot's brain, loadout (your robot, a base robot, or any challenge bot's) and maze, and re-runs the match as practice.
- "Camera" switches between the isometric and 2D views.
- The result stays hidden until the replay reaches the end. Events appear as they happen.
- Vision cones are grey while Unaware, yellow while Reacting and red while Aware.

The result line shows the match `stateHash`. The default match (Hunter vs Camper, seed 1) gives the same hash in the
browser as `npm run demo` does in Node, which is the browser half of the determinism check in spec 12.11.

## Not built yet

Live duels, friend challenges, tournaments and seasons. Mines, audio sensor, radar, stealth treads, the Rail and
Launcher guns, and levels above 10. Custom art (a bought or drawn asset pack) and mobile packaging. Password reset and
account deletion.
