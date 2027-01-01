# vrfview replay bundle v1

One UTF-8 JSON object, optionally gzip-compressed. Recommended extensions are `.vrfview.json` and `.vrfview.json.gz`. The browser sniffs gzip bytes `1f 8b`. The validator in [src/model.ts](../src/model.ts) rejects unsupported versions before indexing the match.

**Reader compatibility.** This reader accepts older v1 bundles that omit optional observations. The v1 vocabulary now includes explicit Spike clears. Bundles using `seconds: null` on a fuse or progress event, or `section: 0` or `section: null` on progress, require reader `0d446a8` or later. Earlier validators may reject those values or ignore a reset. Existing values retain their meanings. Changes to units, sample stride, existing event semantics or required fields need a new version.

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

Round objects have `{number, sourceNumber?, sourceBase?, start, live?, post?, end, attack?, winner?, result?, scoreAward?, hasPlayedResult?, loadouts?, tactics?}`. `number` is the one-based display index. `sourceNumber` preserves the upstream ordinal, including zero. vrfkit uses zero-based numbering. One-based producers can set `sourceBase: 1` on the first round. An unknown opening or missing evidence limits side changes to neutral dividers. Overtime requires consecutive, fully scored rounds and a tie after two equal halves.

`winner` gives score credit. A started surrender award can carry `scoreAward: true` and `hasPlayedResult: false`. Either signal or `result: "surrendered"` withholds a tactical win or loss. Unstarted awards do not add timeline segments.

`start` includes an observed round reset when available. The interval includes `start` and excludes `end` except at the final seek position. The phase order is `start ≤ live ≤ post ≤ end`. An observed `live` marks the end of buying. A live timestamp equal to `end` leaves no playable live phase, so entry uses `start`. `post` marks the start of post-round. A plant starts post-plant, and defuse or explosion ends the fuse countdown even without a post-round timestamp. Missing phase evidence gives a recording clock.

`attack` and `winner` are stable Red or Blue team identities. Attack and defense are computed **per round**, which supports side swaps and overtime. Common results include `elimination`, `defuse`, `detonation`, `bomb_detonated` and `time_expired`. The score includes earlier known outcomes and the current round once post-round begins. No winner is inferred from deaths alone.

Direct imports compare resends by actor, component and declared round. Typed results must also match their original array index. Valplay supplies compact arrays of changed rows. The selected winner and role must occur together. Conflicting updates or rejected round verification leave the affected score, outcome and sides unknown while preserving the recording interval. A winner alone gives partial coverage.

An optional round member `loadouts` is a list of unique `{p, primary, sidearm, armorType}` snapshots at the recorded `live` boundary. Each inventory slot is required in a snapshot. A null slot means an observed zero item reference. A missing player means incomplete evidence. In particular, the absence of a primary or shield write cannot establish an empty slot. The bridge checks typed inventory bindings, slot contents and actor classes before exporting public equipment names. It omits ambiguous bodies and incomplete inventories. Older v1 files without snapshots may record only the equipped item. The [displayed values and buy classification](../README.md#reading-the-numbers) are computed locally from public prices and are never written as replay facts.

An optional `tactics` object identifies a matched engagement report. Its optional `firstHit` and `firstKill` are contacts with `{t, p, target}`. The two roster indices must be distinct. Team membership is checked separately. A contact belongs to the interval from `start` inclusive to `end` exclusive, with the final recording endpoint included. The optional `clutches` array holds `{t, p, against, end?, won?}` windows. `against` is the positive number of opponents at the start. An empty array means the report found no windows. Missing or unresolved evidence can leave members absent. Readers should avoid filling gaps in a verified report with heuristic results.

Each change requires `{t, p}` and carries absolute observations. Apply equal-time writes in order. Zero is observed, omission preserves the previous value within its lifetime, and an explicit `null` clears a nullable field.

| Optional state members | Meaning and reset rules |
| --- | --- |
| `hp`, `overheal` | Separate life balances. Clear both at round start or revival, before new writes. No default opening health. |
| `temporary` | `instant` for a return such as Phoenix, `down` for knockdown, or `null` on recovery. These do not count as kills. The viewer briefly marks an instant return. A later positive HP reading can clear a knockdown. |
| `armorType`, `armor`, `regenPool` | `Heavy`, `Light`, `Plasma` (Regen Shield) or `null`, plus independent numeric or null shield and reserve balances. A new type write invalidates both old balances before simultaneous values apply. |
| `weapon`, `equippedSlot` | A held item label or `null`, or an equipped ability slot (3, 4, 5 or 9). Changing the held item clears the previous item, ammunition and reload state. |
| `magazineAmmo`, `reserveAmmo`, `reloading` | Non-negative integer counts and a boolean for the current item. Each can be `null`. |
| `credits`, `ult`, `ultReady`, `assists` | Recorded credits, ultimate points, explicit boolean readiness and cumulative assists. A points change invalidates previous readiness. Points alone do not establish a patch-specific cost. |

Ammo and reload observations require a matching component and outer item. Modern component groups require the known field checksum. A legacy row without a group or checksum also needs an identifiable weapon class. Contradictory layouts are counted in diagnostics.

Death and revival are events. Only credits, ultimate points, readiness and assists can seed play from pre-roll or gaps. HP, overheal and temporary conditions expire at every round start. A new temporary state discards stale HP and overheal while preserving same-tick readings.

Revival, death before the next round, uncertain life continuity and gaps in time or source numbering clear gear and shields. Across consecutive rounds a side change resets equipment, credits and ultimate state when a switch occurs after the preceding start and through the new start, and multiple players receive the same positive opening credit balance at the same time by buy-end. A marker on the new start applies only to that boundary. New writes at the boundary apply after the reset.

A handoff to a new body invalidates the old hand. After any equipment reset, ammunition requires a new equip and all three priced slots need fresh contents for a loadout. Binding an empty inventory slot differs from observing a depleted shield. An item-only measurement requires a unique matching attached section. A revival clears visible shield values and any Plasma reserve. A new measured value can identify the same live shield again through the same pawn’s attached section, or through an item-only write when both its owner and instigator identify that pawn. A rebind, transfer or closure prevents recovery by the old holder. Plasma reserves otherwise follow a live item across transfers and expire on closure. See [the seek index](../src/vitals.ts) for the reset order.

The [life index](../src/lives.ts) applies the same rule to every input format. Estimated kills and revivals have no authority. A victim can die only once per life. Death and revival records share a millisecond clock without a common packet sequence. If both target the same player on one tick, the viewer applies each once, beginning with the transition from the prior state. A dead player returns then dies, while a living player dies then returns. Diagnostics count these inferred orders. Kill heat, round totals and personal kills count credits only, excluding self, known friendly and unattributed deaths. The feed retains measured death markers. A self-attributed Spike explosion ends the life without adding a scoreboard death.

### Tracks

A track is `{p, samples, cuts?, gaps?}`. `p` references a player. Every six consecutive numbers in the flat, non-empty `samples` array are **`[t, x, y, z, yaw, pitch]`**. Times strictly increase within each track. At yaw 0° the player faces positive world X. Positive yaw turns toward positive world Y. Optional `cuts` are strictly increasing sample timestamps after the first sample. A cut begins a new continuous span, for example when the observed pawn changes.

Optional `gaps` are strictly increasing reset timestamps after the first sample where no position was established. Stop interpolating at the reset and hide the player until another sample arrives. A reset transform can supply a point only when the first following movement is valid, belongs to the same body and life, and arrives within 480 ms. Packet order establishes whether a same-tick move is a correction or belongs to the previous life. A verified correction takes precedence. Without packet order, as in Valplay, tied moves are counted and withheld until a later observation can corroborate the transform. Only inserted transforms count toward `respawnPoses`.

The packer joins known pawn lifetimes, rejects ambiguous ownership and removes parked coordinates using X and Z. It can include typed reset poses. It keeps the last correction at each timestamp, then retains actual samples per time bin and around boundaries such as gaps, returns, cuts and teleports. `sampleHz: 0` keeps distinct source times.

After wire validation, the worker transfers each track to playback in a `Float64Array`. Local callers can pass ordinary number arrays directly. Playback reuses the supplied samples, looks up positions by binary search and interpolates along the shortest angular arc. It holds the earlier pose across gaps over 1,250 ms, jumps of at least 1,600 cm or jumps of at least 500 cm within 50 ms. Interpolation stops at cuts, deaths, revivals and round boundaries. An exact death-tick sample is eligible. Later samples cannot move that marker or supply a delayed shot origin. There is no pose before a span's first observation. After the final sample, identified players can retain their pose within that round. A death or engagement can use a pose up to 1,250 ms old. A kill position can supply a missing victim location. Heat and terrain exclude post-death motion until revival or round reset. Browser imports can set `provenance.roster` to `actors` for anonymous paths that disappear after the last sample. The default is `players`.

## Events

Every event has `{t, kind}`. Optional player references are `p` for the actor and `target` for the affected player. `end`, when supplied, closes a half-open interval and must be at least `t`. `at` is a world position. `vector` is a direction, `weapon` is a label, and `radius` is a positive observed radius in centimetres.

| `kind` | Additional members and interpretation |
| --- | --- |
| `kill` | `p?`, `target?`, `at?`, `weapon?`, `head?`, `wallbang?`, `assists?`, `postPlant?` and `tradeMs?` (1–5000). A missing or self killer earns no kill. A self-attributed Spike death ends the life without adding a scoreboard death. |
| `revive` | `p?` is the revived player and `caster?` identifies the rescuer. An unresolved target keeps the event time without assigning a player. A new round also clears the death marker. |
| `damage` | `p?` dealt `amount?` to `target?`, who lost `taken?`. A separate `credit?` can identify the credited killer. Also `at?`, `lethal?`, `head?`, `wallbang?`, `weapon?` and `estimate?`. Never derive health by subtraction. |
| `footsteps` | Optional viewer input for sound rings. Supply `at` or a tracked `p` at the event time. The pinned bridge and WASM decoder do not emit this tag or claim coverage for it. |
| `shot` | `p?`, `at?`, `vector?`, `extraVectors?`, `projectileCount?`, `weapon?`, `ammo?` and `burst?`. Among the first 15 numbered slots, `vector` holds the first valid direction and `extraVectors` the remaining valid directions in slot order. The independent nonnegative `projectileCount` can be zero or absent. Drawing a ray requires a recorded origin. One firing record stays one event. |
| `smoke`, `ground`, `trap` | `at?`, `motion?`, `radius?`, `referenceRadius?`, `fadeAt?` and `end?`. Paired wire anchors can supply `points`. A ground radius is an outer extent. A verified zero scale with zero final count and no cells gives `emptyPatch: true` on a ground event. It stays in the log without a coverage shape. |
| `wall` | `at?`, `points?`, `times?`, `segments?`, `wallPath?`, `estimate?` and `end?`. A polyline grows as vertices arrive. An actor without geometry can appear as a point. |
| `patch`, `cells` | `points?` holds the observed hull or projected cell centers. `active?` and `estimate?` qualify the evidence. Confirming a hull requires a build-specific status name or a checked fragment history. Named invalidations and paired replacements retire the previous item. Geometry does not establish a damage result. |
| `blind` | `target` or, if absent, `p` is the affected player. `end?` bounds the halo. |
| `ability`, `ultimate` | `p?`, `slot?`, `at?` and `end?`. Cast history uses the source phase and round clock. The bridge counts rising `bUltimateActive` transitions and records server marker counts separately. See below for `ability` placement and targeting. |
| `carry`, `drop` | `p?`, `at?`, `motion?` and `end?`. Carrier and pickup intervals expire at their recorded end. |
| `planting`, `defusing` | `p?`, `end?`, `outcome?`, `active?` and `seconds?`. A false `active` stops a defuse. Outcomes can be `planted`, `completed`, `cancelled`, `superseded`, `open_at_end` or `bomb_closed`. |
| `plant` | `p?` is the planter. `site?`, `at?` and `seconds?` describe the observed site, location and starting fuse. |
| `fuse`, `progress` | `seconds?` records remaining fuse or measured defuse progress. Zero is a measurement. An explicit `null` clears it. An omitted fuse value preserves the last reading. A progress `section` of 0 resets the checkpoint and older progress, 1 records half, 2 marks completion and `null` clears the checkpoint. Omitting `section` preserves the last checkpoint. |
| `defuse`, `explode` | `p?` and `at?`. These terminate the objective state. |
| `switch` | An observed team switch marker. The round's `attack` field controls side assignment. |

Exact alive counts require a current body observation or a recorded death for every listed participant. A death with no victim or a revival with no target suspends exact counts and clutch inference at its timestamp. An unplaced `unknownRevive` diagnostic with no matching marker leaves the timing uncertain throughout the recording. A missing caster alone (`unknownReviver`) preserves a verified target.

Custody and attempts have independent lifetimes. At equal times the viewer applies custody, attempts and measured updates before terminal markers. An open plant has an unknown end and lasts at most until the known custody end, another objective transition or the end of the segment. Only a unique completed defuse ending exactly at the terminal marker can supply a missing operator. The gold ring uses measured fuse time. The teal arc uses recorded progress against seven seconds and honors the checkpoint. A dashed ring marks an attempt without measured progress.

Both `damage` and a uniquely linked `kill` can carry `hitRegion` (`normal`, `head` or `legs`) and a boolean `zoomed`. The game damage region takes precedence over bone names. The legacy `head` flag must agree when supplied. A neck bone by itself is ambiguous.

An ability can supply the damage label when the RPC has no equipped weapon. Direct imports resolve the projectile at the damage packet, since its actor can close later in the same millisecond.

Kill `assists` are an array of `{p, kind?}`. The recognized kinds are `Smoke`, `Blind`, `Reveal`, `Heal`, `Suppression`, `CombatBuff`, `Slow`, `Concussion`, `Resurrection`, `Detain`, `Decay` and `Vulnerable`. The list explains individual credits. The player's state carries the cumulative counter.

### Ability evidence

An effect may include a roster index `p` for its caster or a public character codename `effectAgent` (2–24 ASCII letters) when only the agent is known. Team and side come from the roster and round. On a blind with a known caster, `p` is the caster and `target` is the flashed player. A lone `p` on a blind remains the flashed player. Inventory `slot` values 3, 4, 5 and 9 refer to Grenade (C), Ability1 (Q), Ability2 (E) and Ultimate (X). An ultimate's optional `end` is the falling edge of the observed active interval.

- A plain `ability` is a cast marker. `summon: true` identifies a deployed actor and requires a recognized slot, `at` and `end`. Only a summon can include `openedAt`, the nonnegative absolute opening time no later than `t`. This preserves the actor lifetime when its first located sample arrives later. Setup and cleanup can extend beyond the active gameplay effect.
- `targeting` identifies a separate map observation with `p`, `at` and slot 5 or 9. A `single` or `multi` selection is a click. For multiple locations, `points` contains all selected XY pairs including the first. A `cursor` run has a positive duration and optional `motion` before `end`. Neither selection nor motion implies a cast.
- `points` holds world XY pairs. Optional `times` gives one timestamp per point. `motion` is a flat sequence of `[t, x, y, z]` observations in strictly increasing time order from `t` onward. It updates `at` without interpolation.
- `radius` is measured. A positive `referenceRadius` is an estimated range in centimetres, drawn dashed when a measurement is absent. A location alone has no known size. `fadeAt` marks the start of fading within the interval. Effects without `end` receive a brief marker in the viewer.
- A wall's `segments` hold `{t, end?, points: [startXY, endXY]}` with individual break times. Estimated barrier spans use observed positions and facing. `wallPath` requires `estimate: true` and `points`. A `centerline` traces the source path between walls. A `planned` path has two endpoints. Neither defines a physical width.

### Spike evidence

`viaProxy: "Wingman"` on `carry`, `planting`, `plant`, `defusing` or `defuse` preserves the proxy separately from its optional owner `p`. Custody ends at the first handoff or closure of the item or proxy. Reusing a proxy ID starts a new position and caster history. `progress.section` is 1 at halfway and 2 on completion. `defusing.section: 1` records a resumed attempt. Cancellation clears attempt time while retaining a known checkpoint. A late fuse update provides remaining time only.

Site evidence comes from the rounds report, `PlantedAtSite` and `BombPlantedRPC.PlantSite`. Only adjacent location and nonzero planter fields in that order, with matching packet, time, channel, actor and component, can establish an omitted default A. Truncated calls or conflicting sites prevent this inference. A grouped Valplay call without the original field rows cannot prove adjacency. An explicit site can stand alone.

## Optional review evidence

A v1 bundle can include a top-level `review` object with numeric `revision: 1`. It leaves the core event vocabulary, strides and timing unchanged. A core-only reader can ignore this object. The viewer checks the core first, discards unknown review revisions and isolates malformed families. [The bilingual review guide](REVIEW.md) includes a working extension for the minimal example, limits, links and field definitions.

v1 파일에는 `review` 객체를 추가할 수 있습니다. `revision: 1`은 기본 이벤트와 시간 단위를 그대로 사용합니다. 뷰어는 기본 자료를 먼저 검사하고, 알 수 없는 기록 버전이나 잘못된 기록 종류를 제외합니다. [경기 분석 안내](REVIEW.md)에서 예제와 제한 사항을 확인하세요.

## Provenance

Required fields are `source` (for example `vrfkit`, `valplay`, `jsonl` or `synthetic`), `build` and `vrfkitVersion` (string or null), `redacted` (boolean), `notes` (string array), `counts` and `diagnostics` (numeric dictionaries), `layers` and `manifest`. Optional `sampleHz`, `tables` and `extractors` record sampling, input row counts, tool exits and report coverage.

Python writes `projection: "parquet"` for direct conversion and `"enriched"` when at least one trusted report contributed a view. The viewer also understands `"native"` and recognizes older native vrfkit files from their main-stream note and counters. JSONL and Valplay imports identify the browser projection through `source` and any companion fields through `tables`. Omitted `sampleHz` means sampling is unknown. Zero means original timestamps.

`layers` maps a layer to one of four states. Omitted keys remain unreported for legacy bundles. The viewer lists unknown layer names only in the expandable original metadata.

| State | Meaning |
| --- | --- |
| `present` | Usable observations were found. |
| `partial` | Only some dimensions, references or intervals are available. |
| `empty` | A relevant source was available and no matching records were found. |
| `unavailable` | The source or required decoder was absent. |

`counts` measures bundle observations. State counts include measured zeros and false values and exclude nulls. A zero count needs its layer status to distinguish an empty result from unavailable data. `tables` measures physical input rows. `diagnostics` records discarded or unresolved observations, duplicate timestamps, parked coordinates and other quality checks. The viewer separates successful projectile, ultimate marker and verified kill counts from these issues. `manifest` retains selected counters and flags at their declared schema locations, plus version and build strings. Redacted imports exclude unknown keys, absolute timestamps, free text, paths and account identifiers. Extractor summaries retain only declared nonnegative integer counters. Map paths and agent codes must match the public catalog. Unrecognized values become `Unknown map` and `null` respectively. A missing binary version stays `null`.

### Source coverage

The direct packer reads `manifest.json`, `movement.parquet` and available `actors`, `fields`, `events` and `net_guids` tables. With `--tools` the bridge runs [trusted vrfkit extractors](../python/vrfview_bridge/views.py) from the supplied directory. These are the names after `extract_` and before `.py`.

| Reports | Contribution |
| --- | --- |
| `rounds`, `engagements`, `lives` | Phase timing, outcomes, first contacts, trade and assist credit, clutch windows and life changes |
| `ability_resources`, `map_targeting`, `active_effects`, `blinds` | Phase-relative casts, map selections and cursor runs, effect tracks and blind intervals |
| `spike_carrier`, `spike_interactions` | Carrier, pickup, plant and defuse observations |
| `damage_events`, `firing` | Damage dealt and taken, shot directions and firearm state |
| `armor`, `patch_geometry`, `ground_volumes`, `cellular_patches` | Checkpoint-dependent shield ownership, measured outer radii, terrain fragments and cells |

The bridge reuses the ground report bundled with patch geometry and enables unresolved targeting recovery when checkpoint fields are present. Checkpoint snapshots stay out of the main movement timeline. Each extractor reports `ok`, `missing`, `requires checkpoints`, `unsupported`, `rejected` or `invalid`. Missing or rejected reports leave available direct observations intact. [Browser interchange imports](../README.md#browser-imports) never invoke these tools.

Add `--review` to collect the supported review families. Coverage uses the same `layers`, `counts`, `diagnostics` and `extractors` records as other observations. `projection` describes the core source. A partial projection may carry independent evidence.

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
