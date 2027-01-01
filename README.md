# vrfview — Offline VALORANT `.vrf` Replay Viewer

A zero-backend, offline-first tactical VALORANT `.vrf` replay viewer powered by [vrfkit](https://github.com/yakisoba0728/vrfkit) (Rust/WASM). Drop a local `.vrf` file directly in the browser to play back rounds, follow players, inspect fights, or draw tactical routes on Canvas 2D — no server upload and no Rust install required.

- **Live viewer (zero install, local `.vrf` drag & drop):** [https://yaki.kr/vrfview/](https://yaki.kr/vrfview/) · [한국어 바로 열기](https://yaki.kr/vrfview/?lang=ko)
- **Ecosystem:** Powered by [vrfkit](https://github.com/yakisoba0728/vrfkit) (VALORANT `.vrf` replay parser) · pairs with [vrfscout](https://github.com/yakisoba0728/vrfscout) (scouting & MCP), [vrfclip](https://github.com/yakisoba0728/vrfclip) (highlights & OBS), and [vrfhub](https://github.com/yakisoba0728/vrfhub) (self-hosted replay portal).

**Try the demo first.** The viewer opens on a fictional Bind post-plant with ten players and 26 rounds. Press **Space** to play. Click a kill in the feed to see the hit, then press **B** to replay the preceding three seconds. Click a player to follow. **?** explains the map and shortcuts. Choose **More → Download this demo** for a portable v1 file. The original three-site Foundry scenario is available under **More → Open the Foundry demo** or `?demo=foundry`.

**한국어로 시작하기** · [한국어 데모](http://127.0.0.1:4173/?lang=ko)에서 **Space**로 재생하고, 라운드 번호나 킬 피드를 눌러 원하는 시점으로 이동하세요. 킬을 선택하고 **B**를 누르면 3초 전부터 해당 장면까지 다시 볼 수 있습니다. 플레이어 카드를 누르면 해당 플레이어를 추적하고, 사망 후에는 사망 위치를 표시합니다. **도움말**에서 지도 기호와 단축키를 확인하고, **리플레이 열기**로 내 경기를 불러올 수 있습니다.

**[Coaching and recorded evidence](docs/REVIEW.md)** · Open **More → Review** to compare rounds, find opening fights or inspect coverage. **Recorded evidence** appears when a bundle includes additional observations.

**[경기 분석과 관측 기록](docs/REVIEW.md)** · **설정·정보 → 경기 분석**에서 라운드를 비교하고 첫 교전과 실측 스킬 범위를 확인하세요. 추가 관측 정보가 있는 파일에서는 **관측 기록**도 열 수 있습니다.

## Run the viewer

Use Node.js 22 or newer, npm and Python 3. A modern browser with module workers, Canvas 2D and native gzip decompression is recommended.

```sh
npm ci
npm run dev
```

Open [the viewer on localhost](http://127.0.0.1:4173/). **한국어 / EN** changes the interface and game catalogue language during playback. An explicit [Korean](http://127.0.0.1:4173/?lang=ko) or [English](http://127.0.0.1:4173/?lang=en) query takes priority over the saved `vrfview:lang` preference. Otherwise, a Korean browser starts in Korean and other browsers start in English.

The viewer starts with **zero external requests** in a fresh browser. Game artwork is opt-in under **More → Game artwork**. The setting persists, and [the offline view](http://127.0.0.1:4173/?assets=off) overrides a saved preference. Explicit URL settings take priority at page load. If they conflict, `assets=off` wins. Each direct `.vrf` import starts with artwork off for that replay, even if another match used it. You can enable artwork again in More.

Drop **one original `.vrf`** anywhere in the window or choose **Open replay**. The [bundled decoder](docs/LOCAL_IMPORT.md) runs locally in a worker. It loads only after you choose a replay and confirm any large-file prompt. No Rust installation or separate decoder download is needed.

For a standalone build, run `npm run build`. Serve the whole `dist/` directory over HTTP, including `wasm/`, `licenses/`, `LICENSE` and `NOTICE.md`. Both scenarios work offline. The viewer has no runtime npm dependencies. Build and dev verify the pinned offline package from vrfkit `1c1d9609` (`v0.11.0`) before installing it. See the [deployment guide](docs/LOCAL_IMPORT.md#bundled-decoder-and-overrides) for overrides and `VRFVIEW_WASM_DISABLE=1`.

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Use **Open replay** or drop a set of files anywhere in the window. To open a bundle by URL, serve a **copy** of the built files and a bundle from a private local directory. Append `?bundle=review.vrfview.json.gz&assets=off` to the viewer URL, including the project directory on subpath hosts such as `/vrfview/`. Relative bundle paths resolve from the viewer page. The loader accepts same-origin HTTP(S) URLs and rejects redirects. Each build replaces `dist/`. Keep replay material outside the checkout and public web roots.

## Make a bundle

The Python packer accepts a completed Parquet export or a replay plus a local `vrfkit` executable. Install it in a virtual environment with Python 3.10+ and a compatible PyArrow 15+ / NumPy 1.26+ pair. For PyArrow 15, use NumPy 1.26 on Python 3.10–3.12.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install .
vrfview-pack --help
```

With dependencies already installed you can substitute `python python/vrfview_pack.py` for `vrfview-pack`. In these examples, `VRFKIT` points to a trusted local vrfkit checkout, and `WORK` is a private directory outside this repository.

```sh
# Pack an existing export directly.
vrfview-pack --export "$WORK/export" --out "$WORK/review.vrfview.json.gz"

# Keep the native 12 Hz main-stream output, without a temporary export.
vrfview-pack --vrf "$WORK/input.vrf" --vrfkit "$VRFKIT/target/release/vrfkit" \
  --backend cli --out "$WORK/native.vrfview.json"

# Add verified views to an existing export.
vrfview-pack --export "$WORK/export" --tools "$VRFKIT/tools" \
  --out "$WORK/analysis.vrfview.json.gz"

# Also collect verified review evidence when available.
vrfview-pack --export "$WORK/export" --tools "$VRFKIT/tools" --review \
  --out "$WORK/evidence.vrfview.json.gz"

# Export with checkpoints, pack, then remove the temporary export.
vrfview-pack --vrf "$WORK/input.vrf" --vrfkit "$VRFKIT/target/release/vrfkit" \
  --tools "$VRFKIT/tools" --out "$WORK/analysis.vrfview.json.gz"
```

| Option | Behaviour |
| --- | --- |
| `--export DIR` or `--vrf FILE` | Choose one. The replay route runs `vrfkit export` with checkpoints. `--vrfkit PATH` selects the executable, defaulting to `vrfkit` on PATH. |
| `--backend cli\|py\|auto` | For `--vrf`, validate and preserve the redacted native output. `auto` prefers the optional Python binding and uses the CLI if the binding is unavailable. Omit `--tools`, `VRFKIT_TOOLS` and `--review` for this route. |
| `--tools DIR` | Run [trusted upstream extractors](docs/BUNDLE_SCHEMA.md#source-coverage) in temporary directories. Defaults to `VRFKIT_TOOLS` when set. The packer never downloads tools. |
| `--review` | Include [optional evidence](docs/REVIEW.md) from trusted tools. Requires `--tools` or `VRFKIT_TOOLS`. Use Python 3.11+ with current upstream tools. |
| `--hz N` | Integer from 0 to 1000. The default 12 Hz bins preserve observed timestamps, XYZ, yaw, pitch and discontinuities. Zero keeps every distinct valid time after filtering. |
| `--redact` / `--no-redact` | Anonymous `Player 1` through `Player N` labels in player-state order by default. Only the full `--no-redact` switch exposes available account subjects. Choose at most one of these flags. |
| `-o`, `--out`, `--output` | Write strict JSON to `.json` or `.json.gz`, defaulting to `replay.vrfview.json.gz`. Choose a destination outside the export directory, separate from every input. The packer replaces the destination atomically and reserves `manifest.json` and its compressed form in any letter case. |

For the most complete review, use checkpoints, `--tools` and `--review`. This adds engagement and assist evidence, map targeting, blinds, ground geometry and other recorded details. **More → Replay details** shows layer coverage, extractor status and source counters. To prepare a new export separately, run `vrfkit export "$WORK/input.vrf" --out "$WORK/export" --checkpoints`.

**Keep replay material private.** The packer publishes plain and compressed outputs with owner-only permissions on POSIX systems. With redaction on, the packer excludes replay filenames, local paths, match and account identifiers, wire payloads and manifest free text. Gzip headers omit filenames and timestamps. Movement and match details can still identify a match.

## Browser imports

| Select together | What the viewer can recover |
| --- | --- |
| One local `*.vrf` | [Built-in browser decoder](docs/LOCAL_IMPORT.md). Confirm at 48 MiB, use native conversion above 256 MiB. No raw URLs or outer gzip wrappers. |
| `*.vrfview.json` or `*.vrfview.json.gz` | The [v1 contract](docs/BUNDLE_SCHEMA.md), validated in a worker before playback. Gzip is detected by its magic bytes. |
| Valplay `manifest.json`, `events.ndjson` and `movement.ndjson` | Ownership, movement, server events and supported property and combat records. Include the matching `net_guids.jsonl` for equipment class lookups. Include both `net_guids.jsonl` and `fields.jsonl` for typed changes such as shield balances and repeated same-tick writes. |
| `movement.jsonl` with optional `events.jsonl`, `actors.jsonl`, `fields.jsonl`, `net_guids.jsonl` and export `manifest.json` | Streamed vrfkit tables. Supply all five tables for the most coverage. Without player ownership, moving actors appear as independent anonymous paths. |

Older v1 files still open. Files with explicit Spike timer or checkpoint clears need reader `0d446a8` or later. See [reader compatibility](docs/BUNDLE_SCHEMA.md#vrfview-replay-bundle-v1).

The interchange routes show **Partial replay**. They sample movement at 12 Hz and cannot run the Python extractors. Use the Python packer for Parquet. Direct `.vrf` import also shows partial coverage. It uses the native main stream and skips checkpoints. **Cancel** or **Escape** keeps the current replay and drawings. If decoding is disabled or blocked, the viewer shows a local CLI command.

**브라우저에서 직접 열기** · 원본 `.vrf` 파일 하나를 창 어디에나 놓거나 **리플레이 열기**를 누르세요. [내장 디코더](docs/LOCAL_IMPORT.md)는 파일을 열 때만 불러옵니다. 48 MiB부터 확인이 필요하며 256 MiB를 넘으면 로컬 명령으로 변환하세요. **취소**하거나 **Esc**를 누르면 기존 경기와 그림이 유지됩니다. 체크포인트와 일부 효과는 직접 열기에 포함되지 않습니다. `?assets=off`로 열면 외부 요청이 없습니다.

For typed Valplay imports, keep the Valplay manifest and use the complete registry and field schemas from the same export. The viewer checks column encodings, values and adapter row counts. It requires a matching nonzero player or equipment handoff, consistent final bindings and matching damage calls before replacing grouped records. If the companions fail these checks, open the three Valplay files alone for grouped playback. A verified registry can also be used without the fields table.

For the two interchange formats, run the current `vrfkit_tools` commands from a trusted checkout with Python 3.11+, PyArrow and NumPy. The 24 adapters under `tools/` are for the bridge and must stay beside their matching `vrfkit_tools/` package. With `--review` the packer supports all 20 Review v1 families, including the reserved `lastSeen` family, which stays unavailable without verified observations.

```sh
cd "$VRFKIT"
python -B -m vrfkit_tools valplay "$WORK/export" --out "$WORK/valplay"
for table in net_guids actors events fields movement
do
  python -B -m vrfkit_tools jsonl --export "$WORK/export" \
    --table "$table" --out "$WORK/$table.jsonl"
done
```

## Review a round

- **Round strip** shows the winning side in coral for attack and teal for defense. The small upper and lower bars identify the Red and Blue teams across side swaps. Hover or focus a round for its score, duration, result, kills, available loadouts and clutch outcomes. The viewer marks overtime after two equal, tied halves and a side change. Use **Display → Hide future round winners** to review without seeing results ahead of time.
- **Timeline** previews an exact timestamp and event. Clicking or tapping the marker seeks to that millisecond. Drag to scrub freely. Use **Live**, **First hit**, **Plant** and **Next kill** to navigate the current round. If only kills are recorded, the first action is labeled **First kill**. **3s before** replays the setup and stops at the selected moment.
- **Events** opens on the current row. Scroll to inspect another moment and select **Now** to resume following. Filter by kills, Spike events, abilities, round or player. **Combat** includes recorded shots and damage. On phones, use the team summary below the map to reach a roster. The event panel uses that space in portrait and sits beside the map on short landscape screens.
- **Clock** counts down buying, shows elapsed live time and uses the recorded fuse after planting. A plus sign marks elapsed time. A late fuse sample supplies remaining seconds only. The timeline measures from round start. The post-round clock counts down to the segment end.
- **Spike** distinguishes carriers, drops, plant and defuse attempts, completion and detonation. Wingman can carry or interact on behalf of the player. A cancelled defuse can retain a recorded halfway checkpoint. The attempt timer and fuse are independent.
- **Player cards** show identity, role, weapon or equipped ability, ammunition, credits, health, armor, ultimate and K/D/A as space and evidence permit. Hover for details including reloads, regeneration reserve and overheal. A dash means unknown. A shield icon can have an unknown balance. An active interval or explicit ready state lights the ultimate.
- **Follow** a card or map token to inspect round kills, enemy damage and aim. Click **Stop following** to leave. A faded portrait marks a known death location until revival or the next round. Select it to review the kill. A temporary return or knockdown has its own status.
- **Display** groups map, player and combat options. **Watch** keeps names, view cones and damage off except for the followed player. **Analyze** adds these details, equipment, health, trajectories and three-second trails. Individual switches allow a custom view. Toggle **Map callouts** to see localized area and site names where space permits. These basic cones show facing direction and ignore walls. Use **Pro → Vision Cones** to account for recorded cover. Shot traces show recorded projectile directions, including pellet spread, without estimating impact points.
- **Heatmap** toggles the selected overlay. Its arrow opens the filters. Use **More → Review** for round ranges, team, side and player filters, opening fights, plants, utility, economy, trades and anonymous exports. Position density depends on the recording rate. Coverage counts each affected cell at most once per round.
- **Recorded evidence** lets you step through measured wall points, inspect weapon handoffs and read other optional observations. See the [bilingual guide and schema](docs/REVIEW.md) for the evidence behind each label.
- **Draw** opens the floating tools for moving the map, freehand lines, arrows, circles and measuring distance or angle. Undo and clear apply to the current round. Drawings stay in memory until the replay is replaced.
- **Map targeting** shows observed cursors and confirmed locations separately from deployed abilities. A target selection alone cannot confirm a cast. An actor lifetime can include setup and cleanup. Dashed paths or circles mark an estimate, a planned path or an unknown size. Recorded wall segments can break independently.
- **Help → Agents in this replay** shows the selected agent's role, abilities and available passives. Follow a player first to open their agent by default. **Weapons and shields** shows current shop prices, weapon stats, damage by range and shield descriptions. Both references require game artwork and reflect the current catalogue, which can differ from the recorded patch.
- **Estimated maps** use movement occupancy and median elevation. Spawns use team positions. Recorded plants anchor sites, with P1, P2 and so on for unnamed clusters. The estimate cannot establish collision or visibility.

### Pro tools

Choose **Pro** at the end of the round strip. The toolbar scrolls horizontally on narrow screens. The controls, statistics and video run locally, with no upload or extra artwork requests.

- **3D View** tilts the existing map. Drag horizontally to orbit, vertically to tilt, use the wheel or zoom buttons, and press **R** to reset. Player stems connect recorded heights to a common plane below the lowest in-range sample. Hover for height relative to the median. Smoke spheres use available radii. Wall heights and shot/kill curves are illustrative. Recorded projectile trails stop at the playhead. Return to 2D for forecast paths.
- **Crosshair Preview** accepts a version-zero profile such as `0;P;c;5;h;0;0l;4;0o;2;0a;1;0f;0;1b;0`. The SVG shows primary aim at rest, with one CSS pixel per unit. Copy preserves validated ADS and sniper sections. Movement error, firing spread and game-specific display scaling are outside the preview. Selecting a player with data also shows a copy button on the board and a thumbnail in the scoreboard. If clipboard access is unavailable, the code is selected for manual copying.
- **Vision Cones** traces 65 rays across 103° out to 25 m for all living players, one side or the selected player. Active smoke radii, moving smoke and recorded wall segments limit the view. The overlay cannot account for map collision, floor separation, unknown radii or unrecorded cover.
- **Scoreboard** follows the playhead in both directions. Select a row to follow that player. ADR uses recorded enemy damage across played rounds including the current round. FB counts first bloods and P/D counts plants and defuses. VAL HS% divides head hits by enemy hits with recorded regions. CS2 HS% divides confirmed headshot kills by all credited kills. A dash indicates an unavailable percentage. Partial recordings can undercount events.
- **VOD Sync** opens a local MP4 or WebM beside the map. You can also drop one video anywhere. Pause both views at the same round start or kill and choose **Sync to Playhead**. The offset equals video time minus absolute replay time. Adjust by ±0.1 or ±1 second. Use either view to play, pause or seek. Unlock to choose a different anchor. Playback depends on browser codec support. The video stays in memory when switching panels. **Clear video**, replacing the replay or leaving the page releases the local reference.
- **Sound Rings** estimates the reach of shots, ability casts, estimated impacts at measured projectile endpoints and Spike interactions, including an approximate once-per-second planted pulse. These visual cues do not measure audibility or use the video's audio. **Elevation** colors the existing high and low arrows. Hover a token for its height relative to the map median.

**프로 도구**는 라운드 목록 오른쪽의 **프로**에서 열 수 있습니다. **시야각**은 기록된 연막과 장벽을 반영하며 맵 지형은 반영하지 않습니다. **스코어보드**의 행을 선택하면 해당 플레이어를 따라갑니다. **VOD 동기화**에서 로컬 영상을 열고 지도와 영상을 같은 장면에 맞춘 후 **재생 시점에 동기화**를 누르세요. **사운드 링**은 소리의 범위를 추정하며 **높낮이**는 맵 중앙값을 기준으로 표시합니다. 영상은 업로드되지 않습니다.

**3D 뷰**에서 좌우로 드래그하면 회전하고 위아래로 드래그하면 기울기가 바뀝니다. 휠로 확대하거나 축소하고 **R**로 초기화하세요. 사격과 킬의 곡선 및 장벽 높이는 설명용이며, 기록된 투사체 궤적은 재생 시점까지만 표시됩니다. **조준선 미리보기**에 코드를 붙여넣으면 정지 상태의 기본 조준선이 표시됩니다. 조준선 정보가 있는 플레이어를 선택하면 **공유 코드 복사**를 사용할 수 있습니다.

Portable v1 players can provide `share_code`, a `crosshair` string, or decoded `crosshair.settings.primary` (also `crosshair.primary` or a direct primary object). Review revision 1 accepts `crosshairs` rows or an `updates` array under `crosshairs`. Each row needs a local `p` or an explicitly mapped `player_slot`, plus a code or settings. Optional `t` or `time_ms` selects the first visible millisecond. The viewer never guesses roster order from a slot number. The pinned direct decoder remains unchanged.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| Space | Play or pause |
| `[` / `]` | Step through movement timestamps |
| J / L | Jump five seconds backward or forward |
| V / F / P / K | Live start / first hit / plant / next kill |
| B | Replay up to three seconds before the selected moment |
| `,` / `.` | Previous or next timeline marker |
| ← / → | Previous or next round |
| 1–9 / 0 | Follow the corresponding roster slot |
| R / double-click | Reset camera |
| H | Toggle heatmap |
| Ctrl or Cmd + Z | Undo the last drawing |
| Esc / ? | Cancel or close / show shortcuts |

Playback supports 0.25×, 0.5×, 1×, 2×, 4× and 8×. Playback continues across rounds, skipping unrecorded gaps. **Display → Skip buy phases** advances to observed live starts. Repeat loops the current round. Help pauses playback. With the timeline focused, arrows move one second, Shift + arrows move 100 ms, Page Up and Page Down move five seconds, and Home and End seek to the current round's limits. Scroll over the board to zoom around the pointer. Drag to pan. The scale bar is metric.

### Reading the numbers

The round strip treats a side change as a switch. It labels a first half of at least two rounds when a continuous scoring history also shows a shared balance reset or a later tie after two equal halves and another switch. Hiding winners delays those labels until the supporting rounds end. Explicit score awards have no buy classification.

**Loadout** totals a team's observed primary, sidearm and shield at the end of buying using current public shop prices. This measures replacement value, including retained items. It excludes abilities and does not establish purchases or historical patch prices. Older files may show **Equipped** for the currently held firearm and shield only. Missing player observations, unidentified slots or missing prices suppress the affected total. The separate card balance is the recorded player's credits.

The four buy labels are viewer classifications. A team with only sidearms is **Pistol** at a recorded half opening and **Eco** otherwise. A **Full** buy requires every player to have a primary and shield, with their average combined price at least that of the current Vandal plus Light Shields. Spare pistols do not raise that average. Other priced combinations with a primary are **Half**. A missing benchmark leaves the classification blank when it is needed.

**First Blood** marks an opening enemy kill. **Trade** marks a teammate eliminating the killer within five seconds of the earlier death. Same-time kills cannot trade one another. Round counts begin at **2K** and an **ACE** requires all five distinct opponents. Verified engagement data supplies opening contacts, trade timings and clutch windows when present. For older files the viewer uses roster and position evidence to recognize a sole survivor against known opponents. A revival can end the window.

A selected kill links the participants and shows their three-dimensional separation when both positions are available. The link cannot establish line of sight. A unique compatible lethal contact from the kill tick through 50 ms later supplies hit damage in rounds with verified tactics. Other rounds use a ±100 ms window. **Events** distinguishes damage dealt, actual loss, recorded hit regions, zoomed shots and credited assists. A neck hit counts as a headshot when the damage region says so. A self-attributed Spike death ends a life without incrementing the official death counter.

## Calibrate a map

Most game maps align automatically. Some Team Deathmatch maps have a minimap image with no usable coordinates. Choose **More → Align game minimap** and click two matching points on the estimated layout and on the downloaded image, in the same order. **Reset alignment** removes the fit. Only the six transformation coefficients persist in local storage. The image follows the same 24-hour cache policy as other game art.

### Bring your own image

1. Drop a PNG, SVG or WebP onto the viewer, or choose **More → Custom map image → Open PNG, SVG or WebP**. The local image overrides any fetched minimap. Use images you have permission to use.
2. Set opacity, rotate or mirror the image if needed. Board orientation controls turn or flip **all** world layers together.
3. Under **Align map image**, select two known points such as A and B, or leave **Pick on map** selected. Choose **Start alignment**. With manual anchors, click the two locations on the world board first.
4. Click their matching locations on the image in the **same order**. Choose widely separated points. The fit uses actual pixel aspect ratio and preserves the selected mirror orientation.
5. Use **Export JSON** to save the effective affine transform or **Import JSON** to restore one. The [calibration reference](docs/BUNDLE_SCHEMA.md#calibration) also describes multipliers and world bounds. IndexedDB stores local images and alignment by map URL or name. Unnamed maps stay in this session. **Remove saved image** deletes the saved override.

## Runtime imagery and rights

[Valorant-API](https://valorant-api.com/) is an unofficial data service. When you enable game artwork, the viewer requests seven fixed public catalogues in `en-US` or `ko-KR`. It matches the replay to these records locally and uses only the matching PNGs from `media.valorant-api.com`.

| Catalogue | On screen |
| --- | --- |
| Maps | Localized name, match preview, minimap and zoom-aware area names. The map and labels share the [same transform](docs/BUNDLE_SCHEMA.md#calibration). |
| Playable agents | Map and selected portraits, role icons, ability and passive icons where available, localized descriptions and instructions. Recognized ability kills use the same image on the map, in the feed and in Events. |
| Weapons | Kill feed silhouettes or item images, names, current prices, shop categories, fire rate, magazine size, reload time and penetration where available. |
| Gear | Light, heavy and regeneration shield icons, descriptions and current prices. The v1 value `Plasma` maps to Regen Shield. |
| Game modes | The standard bomb mode emblem identifies Spike events when a dedicated item is unavailable. |
| [Mode equippables](https://valorant-api.com/v1/gamemodes/equippables) | A dedicated Spike would take precedence. The current catalogue contains only a tutorial Classic and a Golden Gun. |
| [Currencies](https://valorant-api.com/v1/currencies) | Only an exact match for in-match Creds can supply this icon. The current catalogue offers account currencies such as Kingdom Credits, so balances use text. |

A recorded slot takes priority over an unambiguous agent and effect match. Unidentified effects retain their observed area without a guessed icon. Earlier v1 bundles still play. Repack to add any missing evidence available in the export.

Requests omit credentials and referrers. The provider can see the client's IP and the public assets requested. Replay data, player labels and custom images stay local. Where Cache Storage is available, reduced catalogues are keyed by language and language-neutral PNGs share their public URLs. Both refresh after 24 hours. An offline browser can reuse older entries. Without artwork, the viewer uses text labels, estimated terrain and recorded geometry. Clear site storage to remove the cache and local settings.

The original viewer controls, code and fictional scenarios are [Apache-2.0](LICENSE). Runtime game imagery belongs to Riot Games. **vrfview is an independent fan project. Riot Games does not endorse or sponsor it.** Review [Riot's Legal Jibber Jabber policy](https://www.riotgames.com/en/legal), especially its restrictions on apps, and obtain any required permissions before distributing a product using game imagery. This project grants no license to those assets. See [NOTICE.md](NOTICE.md).

## Development

| Area | Responsibility |
| --- | --- |
| `python/vrfview_pack.py`, `python/vrfview_bridge/` | CLI entry point, bounded Parquet reads, upstream reports, redacted projection and atomic packing |
| `python/vrfview_bridge/classes.json` | Shared class mappings, wire aliases, ability slots and coverage keys |
| `src/model.ts`, `src/file-controls.ts`, `src/reader.ts`, `src/import-worker.ts`, `src/importers.ts` | Wire validation, cancellable loading, gzip, streamed tables and transfer of movement buffers |
| `src/interchange*.ts`, `src/projection.ts` | Actor lifetimes, typed fields, inventory, walls, Spike and movement from JSONL and valplay |
| `src/playback.ts`, `src/lives.ts`, `src/vitals.ts`, `src/motion.ts`, `src/spike.ts`, `src/time.ts` | Movement, life changes, combat and effect intervals and seekable round state |
| `src/rounds.ts`, `src/economy.ts`, `src/tactics.ts` | Round results, observed equipment values, engagements and tactical tags |
| `src/geometry.ts`, `src/terrain.ts`, `src/heat.ts` | World transforms, occupancy contours, elevation and density |
| `src/coaching/` | Filtered review, heatmaps, economy, trades, comparisons, view codes and frame export |
| `src/review/` | Validation, time-indexed evidence, map annotations and inspector |
| `src/wasm-drop/`, `vendor/vrfkit-wasm/` | Lazy local conversion, worker handoff, validation and pinned offline decoder |
| `src/board.ts`, `src/board-input.ts`, `src/markers.ts`, `src/effects.ts`, `src/drawing.ts` | Canvas, hit testing, overlays and per-round drawings |
| `src/assets.ts`, `src/catalog.ts`, `src/names.ts`, `src/map-controls.ts` | Runtime imagery, catalogue matching, local storage and calibration |
| `src/i18n.ts`, `src/descriptions.ts`, `src/controls.ts`, `src/reference.ts`, `src/details.ts` | Korean and English text, tooltips, agent and equipment references, legend and replay information |
| `src/main.ts`, `src/hud.ts`, `src/roster.ts`, `src/transport.ts`, `src/timeline.ts`, `src/event-log.ts`, `web/` | Controls, accessible navigation and responsive match views |

```sh
npm run typecheck
npm test
npm run audit:privacy
CHROMIUM_PATH=chromium npm run test:browser
CHROMIUM_PATH=chromium npm run test:perf
PYTHONPATH=python python -B -W error -m unittest discover -s python/tests -v
ruff check python scripts
ruff format --check python scripts
```

CI uses generated fixtures and local mock imagery in the production build. It runs the browser, TypeScript and bridge checks with PyArrow 15 and 27. After dependency installation these checks run offline. For additional local imports, set `VRFVIEW_SMOKE_INPUTS` to a JSON array of file groups for `npm run test:browser`. Each group must contain paths to a single match with multiple rounds and at least ten players.

### Live imagery verification

Run the separate network-enabled check with Chromium and access to both Valorant-API hosts. The default exercises the Bind demo and a sparse recording in Korean and English. Set `VRFVIEW_REPLAY` to add a private, redacted five-on-five v1 match with a plant, headshots, full positioning and recorded abilities. Add `VRFVIEW_REPLAY_ONLY=1` to skip both synthetic cases. For short or solo recordings, `VRFVIEW_REPLAY_SPARSE=1` checks the available moments without requiring a full match. Set `VRFVIEW_SCREENSHOTS` to an external directory for synthetic-only captures.

```sh
CHROMIUM_PATH=chromium VRFVIEW_REPLAY="$WORK/analysis.vrfview.json.gz" \
  VRFVIEW_SCREENSHOTS="$WORK/screenshots" npm run test:browser:live
```

Each replay and language starts in a fresh profile. The test checks live responses, compares decoded PNG pixels to the image sources painted on the board and displayed on cards, counts projected labels, and seeks to examples of each equipped weapon, shield tier and identifiable effect. It exercises exact marker clicks and touch seeks, pre-roll, following, death locations, filters, focus restoration, map orientation, tools and language changes. The full review runs in both languages at 1500×920, 1280×720, 1024×768, 390×844, 844×390 and 750×460, covering 1×, 1.5×, 2× and 3× display scales. The temporary server binds only to loopback. The script prints aggregate counts and removes its profiles on exit.
