# vrfview replay bundle v1

One UTF-8 JSON object, optionally gzip-compressed. Recommended extensions are `.vrfview.json` and `.vrfview.json.gz`. The browser sniffs gzip bytes `1f 8b`. The validator in [src/model.ts](../src/model.ts) rejects unsupported versions before indexing the match. Additive metadata may be ignored. Changes to units, sample stride, event semantics or required fields need a new version.

## Minimal working example

This deliberately small recording has one observed player, a single round and no combat. Save this object as JSON and open it in the viewer. The example is checked by the frontend test suite.

```json
{
  "format": "vrfview",
  "version": 1,
  "map": { "name": "Practice deck" },
  "players": [{ "id": 1, "team": null, "label": "Player 1", "agent": null }],
  "rounds": [{ "number": 1, "start": 0, "live": 500, "end": 2500 }],
  "tracks": [{
    "p": 1,
    "samples": [0, 0, 0, 0, 350, 2, 1000, 200, 150, 0, 10, 2, 2000, 400, 200, 10, 15, 1]
  }],
  "states": [{ "t": 0, "p": 1, "hp": 85, "credits": 1200 }],
  "events": [],
  "provenance": {
    "source": "synthetic",
    "redacted": true,
    "vrfkitVersion": null,
    "build": null,
    "notes": ["Invented sample. No team assignment."],
    "counts": { "players": 1, "rounds": 1, "movement": 3, "kill": 0 },
    "layers": { "movement": "present", "teams": "unavailable", "kill": "empty" },
    "diagnostics": { "nonFinite": 0 },
    "manifest": { "duration_ms": 2500 }
  }
}
```

## Types and units

A question mark denotes an optional member. Omit unknown optional fields unless a field explicitly uses `null` to clear an earlier observation. All numbers must be finite. A time is a non-negative safe integer in **absolute replay milliseconds**, including every `end` and every animation sample. World coordinates use **Unreal centimetres** and angles use **degrees**. A point has the form `[x, y]` and a position or direction is `[x, y, z]`. Labels are non-empty strings up to 256 characters. Treat imported labels as plain text.

World coordinates, radii and angles can have fractional components. Their absolute values must be at most `Number.MAX_SAFE_INTEGER`. Keep the provenance tree within 64 levels of nesting. Additional player metadata cannot override observed states.

| Required top-level member | Meaning |
| --- | --- |
| `format` and `version` | Exactly `"vrfview"` and integer `1` |
| `map` | `{name, url?}`. `url` is the UE level name such as `/Game/Maps/Terrace/Terrace`. It is a local lookup key. It is never dereferenced. |
| `players` | Non-empty roster of `{id, label, team, agent, role?}`. IDs are distinct positive integers local to this bundle. Team is `"Red"`, `"Blue"` or `null`. Agent is a display name, internal codename or `null`. |
| `rounds` | Non-empty, ordered, non-overlapping segments. `number` runs from 1 in display order. |
| `tracks` | Non-empty array with at most one track per player. A player with no observed movement can remain in the roster. |
| `states` | Sparse player changes, sorted by `t`. Preserve source order at equal timestamps. |
| `events` | Discrete actions and intervals, sorted by `t`. All supplied player references must resolve. |
| `provenance` | Origin, redaction, source coverage and quality counters. |

### Rounds and state

Round objects have `{number, sourceNumber?, start, live?, post?, end, attack?, winner?, result?, loadouts?}`. `sourceNumber` preserves an upstream ordinal including zero. `start` is inclusive, `end` is exclusive except for the last seek position, and `start ≤ live ≤ post ≤ end` when all phases exist. An observed `live` timestamp marks the end of buying. `post` marks the start of post-round. The viewer derives post-plant from the plant event. A terminal defuse or explosion also ends the fuse countdown even when a post-round timestamp is missing. Missing phase evidence gives a recording clock.

`attack` and `winner` are stable Red or Blue team identities. Attack and defense are computed **per round**, which supports side swaps and overtime. Common results include `elimination`, `defuse`, `detonation`, `bomb_detonated` and `time_expired`. The score includes earlier known outcomes and the current round once post-round begins. No winner is inferred from deaths alone.

An optional round member `loadouts` is a list of unique `{p, primary, sidearm, armorType}` snapshots at the recorded `live` boundary. Each inventory slot is required in a snapshot. A null slot means an observed zero item reference. A missing player means incomplete evidence. In particular, the absence of a primary or shield write cannot establish an empty slot. The bridge checks typed inventory bindings, slot contents and actor classes before exporting public equipment names. It omits ambiguous bodies and incomplete inventories. Older v1 files without snapshots may record only the equipped item. The [displayed values and buy classification](../README.md#reading-the-numbers) are computed locally from public prices and are never written as replay facts.

A state change requires `{t, p}`. Its optional fields are `hp`, `armor`, `armorType`, `credits`, `weapon`, `ult`, `ultReady` and `assists`. Values are absolute observations. The latest observation for each member remains in force until another change. `weapon: null` clears a known equipped weapon. `armorType` is `Heavy`, `Light`, `Plasma` or `null`. `armor: null` clears the previous balance. New armor ownership does not establish how much life remains. `ultReady` is an optional boolean observation. Points alone do not establish a patch-specific ultimate cost. Numeric zero is distinct from missing data. Death and revival are events, and K/D comes from attributed kills. No assumed opening health, loadout or assist credit is injected.

### Tracks

A track is `{p, samples}`. `p` references a player. Every six consecutive numbers in the flat, non-empty `samples` array are **`[t, x, y, z, yaw, pitch]`**. Times strictly increase within each track. At yaw 0° the player faces positive world X. Positive yaw turns toward positive world Y.

The packer joins all known pawn lifetimes, rejects ambiguous ownership and removes known parked coordinates using both X and Z. It preserves observed floating-point values, keeps the last correction at a duplicate timestamp, then retains a representative observation per time bin plus final and gap-boundary samples. `sampleHz: 0` keeps distinct source times. No time grid is synthesized.

The viewer constructs `Float64Array` buffers, locates samples by binary search and interpolates along the shortest angular arc. It holds across gaps over 1,250 ms or jumps of at least 1,600 cm. Before a track starts there is no pose. After it ends the last observed pose is available for identified players within that round. A death location or engagement can use a same-round movement sample up to 1,250 ms old. An explicit kill position can supply the victim location when a fresh sample is absent. Browser imports can set `provenance.roster` to `actors` when ownership data is absent. These anonymous tracks disappear after their final sample. The default roster mode is `players`. Rendered position, cone, trail and projected sightline are visual aids.

## Events

Every event has `{t, kind}`. Optional player references are `p` for the actor and `target` for the affected player. `end`, when supplied, closes a half-open interval and must be at least `t`. `at` is a world position. `vector` is a direction, `weapon` is a label, and `radius` is a positive observed radius in centimetres.

| `kind` | Additional members and interpretation |
| --- | --- |
| `kill` | `p?`, `target?`, `at?`, `weapon?`, `head?` and `wallbang?`. A missing or self killer earns no kill. |
| `revive` | `p?` is the revived player. A new round also clears the death marker. |
| `damage` | `p?`, `target?`, `at?`, `amount?`, `lethal?`, `head?`, `wallbang?` and `weapon?`. Damage is never subtracted to invent a health balance. |
| `shot` | `p?`, `at?`, `vector?`, `weapon?`, `ammo?` and `burst?`. A tracer uses observed direction when supplied. |
| `smoke`, `ground`, `trap` | `at?`, `motion?`, `radius?` and `end?`. A dashed, screen-sized symbol means the radius is unknown. |
| `wall` | `at?`, `points?`, `times?` and `end?`. A polyline grows as vertices arrive. An actor without vertices appears as a point. |
| `patch`, `cells` | `points?` holds the observed hull or projected cell centers. `active?` and `estimate?` qualify the evidence. Geometry does not establish a damage result. |
| `blind` | `target` or, if absent, `p` is the affected player. `end?` bounds the halo. |
| `ability`, `ultimate` | `p?`, `slot?` and `at?`. Ability history uses the round's buy-end epoch. The bridge counts rising `bUltimateActive` transitions and records corroborating server marker counts separately. |
| `carry`, `drop` | `p?`, `at?`, `motion?` and `end?`. Carrier and pickup intervals expire at their recorded end. |
| `planting`, `defusing` | `p?`, `end?`, `outcome?`, `active?` and `seconds?`. A false `active` stops a defuse. Outcomes can be `planted`, `completed`, `cancelled`, `superseded`, `open_at_end` or `bomb_closed`. |
| `plant` | `p?` is the planter. `site?`, `at?` and `seconds?` describe the observed site, location and starting fuse. |
| `fuse`, `progress` | `seconds?` records remaining fuse or defuse progress. The UI interpolates between writes. The defuse arc is displayed against a seven-second reference. |
| `defuse`, `explode` | `p?` and `at?`. These terminate the objective state. |
| `switch` | An observed team switch marker. The round's `attack` field controls side assignment. |

An effect may include a roster index `p` for its caster or a public character codename `effectAgent` (2–24 ASCII letters) when only the agent is known. For a blind with a known caster, `p` is the caster and `target` is the flashed player. A lone `p` on a blind remains the flashed player. Inventory `slot` values 3, 4, 5 and 9 refer to Grenade (C), Ability1 (Q), Ability2 (E) and Ultimate (X). An ultimate's optional `end` is the falling edge of the observed active interval. A cast without an end is only a marker.

`points` is an array of world points. `times`, when used, has exactly one timestamp per point. `motion` is a flat sequence of `[t, x, y, z]` observations in increasing time order. It updates the initial `at` location without interpolation. An area effect with no known end gets a short marker in the viewer. It does not acquire an inferred duration in the bundle.

The packer prefers the verified rounds table for plant sites. A direct projection uses the replicated `PlantedAtSite` and `BombPlantedRPC.PlantSite` enum values. A decoded, located plant with neither enum uses the wire default A. Invalid, truncated or conflicting evidence cannot trigger this default. The diagnostic counters distinguish omitted and conflicting sites.

## Provenance

Required fields are `source` (for example `vrfkit`, `valplay`, `jsonl` or `synthetic`), `build` and `vrfkitVersion` (string or null), `redacted` (boolean), `notes` (string array), `counts` and `diagnostics` (numeric dictionaries), `layers` and `manifest`. Optional `sampleHz`, `tables` and `extractors` record sampling, input row counts, tool exits and report coverage.

`layers` maps a layer to one of four states.

| State | Meaning |
| --- | --- |
| `present` | Usable observations were found. |
| `partial` | Only some dimensions, references or intervals are available. |
| `empty` | A relevant source was available and no matching records were found. |
| `unavailable` | The source or required decoder was absent. |

`counts` measures bundle observations. `tables` measures physical input rows. `diagnostics` separates discarded or unresolved observations, duplicate timestamps, parked coordinates, non-finite values and other quality checks. `manifest` retains an allow-list of numeric source metadata, safe version/build strings and quality counters. Original free text, local paths and account identifiers are excluded. A missing binary version stays `null` for exports that omit it.

The direct packer reads `manifest.json`, `movement.parquet` and available `actors`, `fields`, `events` and `net_guids` tables. With `--tools` the packer additionally invokes trusted `extract_*.py` programs for `rounds`, `spike_carrier`, `spike_interactions`, `active_effects` with tracks, `armor`, `damage_events`, `firing`, `blinds`, `ground_volumes` and `cellular_patches`. The last two reports and armor need checkpoints. Status is recorded per view. Missing or rejected views leave available direct observations intact. The bridge never merges checkpoint snapshots into the main movement timeline.

## Calibration

Calibration belongs to the viewer's local map store. The matrix maps world coordinates to **normalized image coordinates** `u,v` with origin at the image's top left. Both dimensions run from 0 to 1 across the original image. The following three examples represent the same invented mapping.

```json
{"xMultiplier":0.0001,"yMultiplier":-0.0001,"xScalarToAdd":0.5,"yScalarToAdd":0.5}
```

Apply the crossed axes exactly as `u = worldY × xMultiplier + xScalarToAdd` and `v = worldX × yMultiplier + yScalarToAdd`. The signs come from map metadata.

```json
{"affine":[0,-0.0001,0.0001,0,0.5,0.5]}
```

For `[a,b,c,d,e,f]`, `u = aX + cY + e` and `v = bX + dY + f`. The viewer rejects singular transforms. Export writes the effective affine coefficients including image flips and rotation.

```json
{"bounds":{"minX":-5000,"maxX":5000,"minY":-5000,"maxY":5000}}
```

Bounds map increasing world Y to the right and increasing world X upward. Two-point calibration solves a uniform-scale rotation and translation in the image's actual pixel space, optionally mirrored. It cannot recover arbitrary skew or independent X/Y scaling. Import an affine transform for those cases.
