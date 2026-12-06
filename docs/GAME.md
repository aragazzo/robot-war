# Robot Battle Maze: Game Design

This document describes the game as it is built today, in one place. It covers what the game is, every rule and number,
and how the pieces fit, so that it can be understood or rebuilt without reading the code. Section 14 lists what would
change in a version where players control their robots directly.

The original brief is `Robot Battle Maze — Game Spec v0.1`; the README has the build history and the balance
measurements. Where they differ from this document, this document describes the current game.

## 1. The game in one paragraph

Robot Battle Maze is a 1v1 online game. Players never steer their robot in a fight. They design its behavior as a graph
of conditions and actions, choose its gun, equipment and upgrades, then send it into an arena against another player's
robot and watch. A match is one round of up to 3 minutes on a small map with buildings, walls, crates and water. The
robot that destroys the other wins. Every match can be replayed, with a trace showing which part of the brain was in
control at each moment, so a loss shows the player what to change.

**Design pillars**

- **Brains over reflexes.** The skill is in the build. Matches are hands-off.
- **The map matters.** Walls block sight and shots. Who sees whom first, and how fast they react, shapes every fight.
- **Every upgrade is a trade-off.** A power budget stops any robot from having everything.
- **Losses teach.** Replays explain what the robot did and why.

## 2. Core loop

1. **Build.** Edit the behavior graph. Pick a gun and equipment, spend upgrade points.
2. **Practice.** Instant fights against bots or your own builds. No rewards.
3. **Fight.** Challenges against 10 fixed bots, or ranked matches against other players' builds. Both pay XP and credits.
4. **Review.** Watch the replay with the graph trace, damage dealt and taken, and time spent blind.
5. **Upgrade.** Spend credits; levels raise the power budget and unlock options. Back to 1.

One loop takes about 5 minutes.

## 3. Match rules

| Rule | Value |
| --- | --- |
| Players | 2, one robot each, no input during the match |
| Time | 20 ticks per second; limit 3,600 ticks (3 minutes) |
| Win | Enemy hull reaches 0 |
| Both at 0 on the same tick | Draw |
| Time runs out | Higher remaining hull %, then more damage dealt, then draw |
| Spawns | Opposite corners, facing away from each other |
| Map knowledge | None at the start. A robot knows only the tiles it has seen |

**Shrinking arena.** To stop robots hiding forever, the ground burns from the outside in. From 2:00 the outermost ring of
tiles burns; more rings follow at even intervals until 2:50, leaving a 7 x 7 safe core in the middle (8 rings on a
25 x 25 map). Standing on burning ground costs 2 hull per second. Armor and shields do not help.

**Each tick runs in five phases**, and both robots read the same start-of-tick snapshot in the first two, so neither
gains from update order:

1. **Sense.** Can I see the enemy? Update what I know of the map.
2. **Decide.** Evaluate the behavior graph; it returns one action.
3. **Move.** Apply both robots' turning and movement together.
4. **Shoot and equipment.** Raise shields, start repairs, resolve shots, then apply all damage at once.
5. **End check.**

The simulation uses only whole numbers and a seeded random generator, so the same builds, map and seed always produce
exactly the same match on any machine. That is what makes replays tiny (builds + map + seed) and lets the server be the
only authority on results.

## 4. The robot

A robot is a small tank: one heading for body, sensor and gun.

**Units.** A tile is 1,000 units. A robot is a circle of radius 300. Headings are whole degrees, 0 = east, clockwise.

**Base stats** (before upgrades):

| Stat | Base | What it does |
| --- | --- | --- |
| Reaction time | 600 ms (12 ticks) | Delay from first seeing the enemy to being able to act on it |
| Sensor range | 7 tiles | How far it sees |
| Field of view | 90 degrees | Width of the vision cone, centred on its heading |
| Move speed | 2 tiles per second | |
| Turn speed | 180 degrees per second | |
| Hull | 100 | Damage it can take |
| Armor | 0 | Taken off every hit (see 6) |
| Processor | 8 nodes | Size limit of the behavior graph |

**Movement**

- The robot is always on a tile centre or on the straight line between two neighbouring tile centres. It moves in four
  directions only.
- To drive, it must face the way it is going. Otherwise it spends the tick turning. Turning on the spot is how it aims.
- One exception: **Retreat** may back away at half speed, keeping its front toward the enemy.
- The two robots cannot come closer than 600 units, centre to centre.
- Routes are shortest paths over tiles the robot knows are floor.

**Seeing**

Robot A sees robot B when B is within sensor range, inside A's vision cone, and no wall tile lies on the straight line
between them. Sight is not mutual: A can see B while B looks elsewhere. Water blocks movement but not sight or shots.

**Knowing: reaction time.** Seeing the enemy and knowing about it are separate, and this is the signature mechanic.

| State | What happens | Next |
| --- | --- | --- |
| Unaware | The enemy comes into view | Reacting, with a countdown equal to reaction time |
| Reacting | Countdown ends, enemy still in view | Aware |
| Reacting | Sight is lost | Unaware; the countdown is thrown away |
| Aware | Sight is lost | Unaware; remembers where and when it last saw the enemy |

- The graph's "enemy visible" is only true while Aware. While Reacting, the robot carries on with what it was doing.
- **Quick re-acquire:** seeing the enemy again within 2 seconds of losing it halves the countdown.
- **Being hit skips nothing:** a hit switches on "took damage" for 1 second, with the direction it came from, but does
  not make the robot Aware.

Two robots rounding a corner into each other is therefore a duel of reaction time plus gun wind-up.

## 5. The behavior graph (the robot's brain)

The brain is a tree. Twenty times a second it is evaluated from the root, top to bottom, and the first action reached is
what the robot does this tick. There are no loops, so it always finishes.

| Node | Behavior |
| --- | --- |
| **Priority** | Tries its steps top to bottom; does the first that yields an action. The root is a Priority |
| **If** (condition) | When the condition holds, tries the steps inside it; otherwise evaluation moves on to the next step |
| **If not** | The same, but runs its steps when the condition is false |
| **If / else** | Runs its Yes steps when the condition holds, its No steps otherwise |
| **Action** | Ends the path |

Every node, the root included, counts toward the Processor budget (8 nodes at the start, up to 40 with upgrades).
A graph cannot fight while a condition has nothing inside it, a value is out of range, it is over budget, or it uses
a node the robot has not unlocked or has no equipment for. If nothing matches, the robot holds still.

**Conditions**

| Condition | True when |
| --- | --- |
| Enemy visible | The robot is Aware of the enemy |
| Enemy within N tiles | Aware, and the enemy is no farther than N tiles (1 to 10) |
| My HP below N% | Hull is under N% of maximum (unlocks at level 5) |
| Enemy HP below N% | Aware, and the enemy's hull is under N% (unlocks at level 5) |
| Gun ready | The gun can fire within half a second: not overheated, not early in its cooldown |
| Took damage | Hit within the last second |
| Lost sight within N s | Was Aware and lost sight no more than N seconds ago (1 to 30) |
| Match time over N s | At least N seconds have passed |
| In the open | Nothing it knows of blocks the line to where the enemy is or was last seen |
| Shield ready | Has a Shield that can be raised now |
| Repair kit ready | Has an unused repair kit |

**Actions**

| Action | What the robot does |
| --- | --- |
| Fire | Turn toward the enemy and shoot when aimed and in range. If out of range, close in first |
| Charge | Drive toward the enemy, or to where it was last seen |
| Chase | Go to where the enemy was last seen, then explore |
| Retreat | Get to the nearest known tile out of the enemy's line of sight, avoiding burning ground |
| Watch | Stop and face where the enemy was last seen |
| Explore | Go to the nearest unexplored area. When nothing is left to see, go to the centre of the map and scan |
| Turn to hit | Stop and turn toward where the last hit came from |
| Sweep | Stop and turn clockwise to scan |
| Hold | Do nothing |
| Raise shield | Needs the Shield |
| Use repair kit | Needs the Repair kit |

**Starter brains (templates)**

- **Hunter** (8 nodes): If enemy visible → Fire. If took damage → Turn to hit. If lost sight within 10 s → Chase.
  Otherwise Explore.
- **Camper** (8): If enemy visible → Fire. If took damage → Turn to hit. If match time over 110 s → Explore (leave
  before the fire arrives). Otherwise Sweep.
- **Skirmisher** (12): hit and run. If enemy visible and gun ready → Fire. If in the open and gun not ready → Retreat.
  If lost sight within 5 s: gun ready → Chase, else Watch. Otherwise Explore.
- **Survivor** (9): Hunter that retreats when its HP is below 30% and the enemy's is not below 40%.
- **Guardian** (12): Hunter that raises its shield when it sees the enemy or takes a hit.
- **Medic** (11): Hunter that uses its repair kit below half hull.

## 6. Guns

A robot carries one gun. Firing has a **wind-up** (the delay after pulling the trigger; switching to another action
during it cancels the shot) and a **cooldown** after the shot. A shot hits if the enemy is in range, within the aim
tolerance and in clear line of sight when the wind-up ends. Each shot (or pellet) then rolls against its accuracy.

| | Blaster | Scatter | Pulse |
| --- | --- | --- | --- |
| Unlock | Start | Level 3, 300 credits | Level 3, 300 credits |
| Damage | 20 | 8 per pellet, 5 pellets | 6 |
| Wind-up | 0.2 s | 0.3 s | 0.1 s |
| Time between shots | 2 s | 3.6 s | 0.5 s |
| Range | 5 tiles | 4 tiles | 5 tiles |
| Hit chance within 1 tile | 100% | 100% per pellet | 85% |
| Lost per tile beyond the first | 4% | 12% | 3% |
| Special | | Hurt most by armor | Ignores armor. Each shot adds 13 heat; at 100 the gun locks until it cools to 0 (1 heat per tick): about 16 s of fire, then 5 s locked |
| Plays as | Balanced: a heavy shot, then time to duck | Corner ambusher | Sustained pressure |

**Armor** takes a flat amount off every hit and every pellet, but never more than half of it.

Guns are deliberately slow. A fight lasts about 8 seconds from first hit to kill, which leaves time between shots to
take cover, repair, raise a shield or peek again. That is where the tactical choices in a brain come from.

## 7. Equipment

One slot from level 3, two from level 8. Each costs 250 credits.

| Module | Effect | Adds to the graph |
| --- | --- | --- |
| Shield | Blocks shots arriving within 45 degrees of the robot's heading for 2 s. The robot's own gun cannot fire while it is up. Ready again 15 s after it drops | Raise shield, Shield ready |
| Repair kit | Once per match, restores 20% of maximum hull over 8 s | Use repair kit, Repair kit ready |

## 8. Progression and economy

| Resource | Earned from | Spent on |
| --- | --- | --- |
| XP (per robot) | Challenges and ranked matches | Levels, automatically: level n needs 100 x n XP. Levels 1 to 10 |
| Credits | The same, plus 100 for the first win of each day. Start with 200 | Upgrades, guns, equipment |
| Power (per robot) | 9 per level | Caps the upgrades in use at once |

**Rewards** against an opponent of level L: win 100 + 10 x L XP and 150 + 20 x L credits; draw 60 XP and 80 credits;
loss 40 XP and 50 credits. Halved against opponents more than 2 levels below. Practice pays nothing.

**Stat upgrades.** Each stat has tiers; each tier gains less than the one before.

| Stat | Tiers (base → max) | Power weight |
| --- | --- | --- |
| Reaction time | 600 → 500 → 450 → 400 → 350 → 300 → 250 → 200 → 150 ms | 1 |
| Sensor range | 7 → 10 tiles in 10 tiers | 1 |
| Field of view | 90 → 160 degrees in 10 tiers | 1 |
| Move speed | 2.0 → 3.5 tiles/s in 10 tiers | 1 |
| Turn speed | 180 → 360 degrees/s in 9 tiers | 1 |
| Hull | 100 → 130 in 10 tiers | 3 |
| Armor | 0 → 3 in 3 tiers | 8 |
| Processor | 8, 10, 12, 14, 17, 20, 23, 27, 31, 35, 40 nodes | 1 |

- Tier n costs 25 x n x (n + 1) credits and uses n x weight power. Any tier can be refunded for 90% of its price.
- Hull and armor carry heavy weights because, measured at equal cost, they were worth far more than any other stat.
- Processor tiers are capped by level: 14 nodes from level 5 (22 from level 12 and up, beyond the current level cap).

**Gun upgrades** work the same way (weight 1) and use power only while that gun is equipped:
Blaster: damage, cooldown, wind-up, range. Scatter: damage per pellet, cooldown, wind-up, spread. Pulse: damage,
cooling, heat per shot, accuracy.

**Unlocks by level:** 3: Scatter, Pulse, first equipment slot. 5: HP conditions, Processor up to 14. 8: second slot.

## 9. Maps

Five maps, 25 x 25 tiles, each built from features: buildings with doorways, solid blocks, walls and fences, crates,
and water. Every map is one half plus its 180-degree rotation, so both spawns face the same layout. Every map has a
walled border, all floor connected, and an open centre tile. The map and the spawn side are picked at random per match.

In the layouts below, `#` is a wall (blocks movement, sight and shots), `~` is water (blocks movement only) and `.` is
floor. Robots start at the top-left and bottom-right inner corners.

### Depot

Two warehouses, container rows and a crate-strewn yard in the middle.

```
#########################
#.......................#
#.............#####.....#
#..........#..#####.....#
#..#######..............#
#..#.....#..............#
#..#........#...........#
#........#..#..#####....#
#..#.....#..#...........#
#..###.###..#...###.....#
#.............#.....##..#
#........##......#......#
#.#..#..#.......#..#..#.#
#......#......##........#
#..##.....#.............#
#.....###...#..###.###..#
#...........#..#.....#..#
#....#####..#..#........#
#...........#........#..#
#..............#.....#..#
#..............#######..#
#.....#####..#..........#
#.....#####.............#
#.......................#
#########################
```

### Crossing

A river splits the map: you can shoot across it, but only cross by three bridges.

```
#########################
#.......................#
#.......................#
#....#####..............#
#....#...#.....##.......#
#....#..........#...#...#
#....#...#......#.......#
#....##.##..............#
#................##.....#
#...#......#.#..........#
#.....#...#...#.........#
#~..~~~~~~~~.~~~~~~~~..~#
#~..~~~~~~~~.~~~~~~~~..~#
#~..~~~~~~~~.~~~~~~~~..~#
#.........#...#...#.....#
#..........#.#......#...#
#.....##................#
#..............##.##....#
#.......#......#...#....#
#...#...#..........#....#
#.......##.....#...#....#
#..............#####....#
#.......................#
#.......................#
#########################
```

### Ruins

Broken buildings with walls missing. Lots of half-cover, few long sight lines.

```
#########################
#.......................#
#............####.##....#
#..##.###....#..........#
#..#....#..........#....#
#..#.........#.....#....#
#..#.......#.###.###....#
#.......#...............#
#..###.##............#..#
#.........#....##.......#
#.........#.........#...#
#......#..#.............#
#.####.............####.#
#.............#..#......#
#...#.........#.........#
#.......##....#.........#
#..#............##.###..#
#...............#.......#
#....###.###.#.......#..#
#....#.....#.........#..#
#....#..........#....#..#
#..........#....###.##..#
#....##.####............#
#.......................#
#########################
```

### Plaza

An open square ringed by buildings, with alleys round the back.

```
#########################
#.......................#
#........#####..........#
#..####..#####..#####...#
#..####..#####..#####...#
#..####..#####..#####...#
#..####.........#####...#
#...............#####...#
#.......#.......#.......#
#.####..................#
#.####..................#
#.####.....#.#.....####.#
#.####.............####.#
#.####.....#.#.....####.#
#..................####.#
#..................####.#
#.......#.......#.......#
#...#####...............#
#...#####.........####..#
#...#####..#####..####..#
#...#####..#####..####..#
#...#####..#####..####..#
#..........#####........#
#.......................#
#########################
```

### Outskirts

Fields with fences, clumps of trees and a farmhouse. Long views, scattered cover.

```
#########################
#.......................#
#.......................#
#..........#####....##..#
#...#####...........##..#
#...#...................#
#...#...#........#......#
#...##.##....##..#......#
#............##..#......#
#................#....#.#
#........##.............#
#..#####................#
#....#.............#....#
#................#####..#
#.............##........#
#.#....#................#
#......#..##............#
#......#..##....##.##...#
#......#........#...#...#
#...................#...#
#..##...........#####...#
#..##....#####..........#
#.......................#
#.......................#
#########################
```

## 10. Game modes

| Mode | How it works | Pays |
| --- | --- | --- |
| Practice | Runs instantly on the player's device. Any brain and loadout against any bot or saved build, on a chosen map | Nothing |
| Challenges | Ten fixed bots, one per level, each with a template brain and upgrades fit for its level. A bot unlocks when the player is within one level of it | XP and credits |
| Ranked | Asynchronous. "Find a match" locks the player's current build and fights the latest locked build of another player. That locked build then defends while the player is away | XP, credits and rating for the attacker; rating only for the defender |

**Challenge bots:** Rookie Camper (1), Scout (2), Brawler (3, Scatter), Sentinel (4, Pulse and shield), Guardian (5),
Survivor (6), Ambusher (7, Scatter hit and run), Field Medic (8), Juggernaut (9, heavy armor), Champion (10).

**Ranked matchmaking**

- Opponents are at most 3 levels apart, closest in rating first (within 100 points, widening to 200, 400, 800, then
  anyone). The same opponent is avoided twice in a row where possible.
- Rating is Elo with K = 32, starting at 1000. Both sides move.
- The ten challenge bots also defend as "house bots", so there is always someone to fight. They only meet players
  within 1 level.

## 11. Replays and review

A replay is the stored record of a match: both robots as they were (brain, loadout, level), the map, spawn side and
seed. The viewer runs the same simulation again and shows it; it reports "Replay verified" when its result matches the
server's. Replays can be shared by link.

While watching:

- **Vision cones** show what each robot can see: pale when Unaware, amber while Reacting, red once Aware.
  A "?" then "!" appears over the robot at the same moments.
- **Fog view** shows only what one robot knows of the map.
- **Events** lists what happened and which condition chose each action.
- **Trace** shows the robot's graph with the path in control highlighted as the replay plays, each node's share of the
  match, damage dealt and taken, shots hit, time Aware, and time "blind" (the enemy was Aware of it and it was not).
- The result stays hidden until the replay reaches the end.

## 12. Screens

| Screen | Purpose |
| --- | --- |
| Sign in | Username and password |
| Build | The graph editor: tap to add a step, tap a step to edit it, drag to move, fold sections, undo. Shows nodes used against the budget and blocks fighting while the graph has errors. Save and load builds; start a practice fight |
| Garage | Level, XP, credits, power; stat, gun and equipment upgrades; the challenge list |
| Ranked | Rating, Find a match, recent matches with replays, leaderboard |
| Fight | The match viewer: play, pause, speed, scrub, isometric or top-down camera, fog view, Events, Trace, practice setup |

New players get an 11-step guided tour through Build, a practice fight, the Trace, the Garage and a first challenge.

## 13. How it is built

- **Simulation core:** plain TypeScript with no dependencies. One function takes two builds, a map and a seed and
  returns the result, a frame per tick and an event log. It runs in the browser (practice, replays) and on the
  server (challenges, ranked). A full match simulates in 5 to 20 ms.
- **Client:** web app; the match view is drawn in code with Phaser (no image files); menus and the editor are HTML.
- **Server:** one Node.js process: accounts, the robot and builds, challenges, ranked, replays. PostgreSQL for
  storage (an embedded PostgreSQL for local use, so nothing needs installing).
- **Fairness:** the server runs every match that pays rewards or changes a rating, from the build the player sends.
  The client never reports a result.
- **Balance tools:** a harness plays every combination of brain, gun, equipment and stat focus against each other
  on every map from both spawns, and reports win rates, draws and outliers.

## 14. Notes for a version where players control the robots

Much of this design exists because the robots are autonomous. For a game where each player drives a robot directly,
this is how the parts divide.

**Carry over largely as they are**

- The arena rules: 1v1 (or more), walls block sight and shots, water blocks movement only, mirrored maps, the five
  layouts in section 9, and the shrinking arena.
- The three guns and their characters (heavy single shot, close-range volley, steady fire that overheats), wind-up,
  cooldown, range, accuracy falling with distance, armor, and the armor-piercing Pulse.
- Equipment: the frontal shield that stops you firing, and the one-use repair kit.
- Progression: XP, levels, credits, the power budget that stops a robot having everything, upgrade tiers with
  shrinking gains, refunds, and unlocks by level.
- Hull, armor, move speed and turn speed as upgradable stats.

**Exist only because the robot thinks for itself, and need replacing or dropping**

- **The behavior graph and the Processor stat.** With a player at the controls there is no brain to build. The
  Processor upgrade has nothing to buy. The templates could survive as bot opponents.
- **Reaction time and the Unaware / Reacting / Aware states.** A human reacts for themselves. The stat could become
  something a player still feels, such as gun wind-up or turret turn speed.
- **Sensor range and field of view as hard limits on knowledge.** For a human these become what is drawn on screen:
  a fog of war, a limited view cone, or a radar. Decide whether the enemy is hidden when out of the cone.
- **Fog of the map** (robots start knowing nothing). A human can see the whole map unless it is hidden on purpose.
- **Asynchronous ranked play and defense snapshots.** They work because a build can fight without its owner. Direct
  control needs both players online at once, real-time networking and live matchmaking.
- **Replay as "builds + map + seed" and the graph trace.** With human input a replay must record the inputs, and
  there is no graph to trace.

**Change in nature**

- **Movement.** Robots here move tile centre to tile centre in four directions and must face the way they drive.
  Direct control usually wants free movement, and a turret that aims separately from the body.
- **Aiming.** Here a shot is decided when the wind-up ends: in range, within a few degrees, clear line. With human aim,
  shots become projectiles or hit-scan rays the player must point, and the accuracy numbers need rethinking.
- **Pacing.** Guns were slowed to about one heavy shot every 2 seconds so that an autonomous robot had time to use
  cover. Human players may want it faster; fight length (about 8 seconds here) is the number to tune.
- **Determinism.** The whole-number, fixed-tick simulation exists so that server and client agree exactly. A
  real-time game with the server in charge of hits does not need it.
- **Fairness.** Here the server runs the whole match, so nothing on the client can cheat. With live input, the server
  must check movement and hits as they happen.
