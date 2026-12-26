# vrfview

A 2D tactical replay viewer for [vrfkit](https://github.com/yakisoba0728/vrfkit). Open a local match, follow a player, inspect a fight or draw a route on a round. The browser renders the replay using TypeScript and Canvas 2D. There is no replay backend.

**Try the demo first.** The viewer opens on a fictional Bind post-plant with ten players and 26 rounds. Press **Space** to play. Pick a round, click a player to follow, or select a kill to replay it. **?** explains the map and shortcuts. Choose **More → Download this demo** for a portable v1 file. The original three-site Foundry scenario is available under **More → Open the Foundry demo** or `?demo=foundry`.

**한국어로 시작하기** · [한국어 데모](http://127.0.0.1:4173/?lang=ko)에서 **Space**로 재생하고, 라운드 번호나 킬 피드를 눌러 원하는 시점으로 이동하세요. 플레이어 카드를 누르면 해당 플레이어를 추적합니다. **도움말**에서 지도 기호와 단축키를 확인하고, **리플레이 열기**로 내 경기를 불러올 수 있습니다.

## Run the viewer

Use Node.js 22 or newer, npm and Python 3. A modern browser with module workers, Canvas 2D and native gzip decompression is recommended.

```sh
npm ci
npm run dev
```

Open [the viewer on localhost](http://127.0.0.1:4173/). **한국어 / EN** changes the interface and game catalogue language during playback. An explicit [Korean](http://127.0.0.1:4173/?lang=ko) or [English](http://127.0.0.1:4173/?lang=en) query takes priority over the saved `vrfview:lang` preference. Otherwise, a Korean browser starts in Korean and other browsers start in English.

For **zero external requests from the first page load**, use [the offline view](http://127.0.0.1:4173/?assets=off). Otherwise the viewer loads game artwork by default. Toggle it in **More → Game artwork**. The setting persists in this browser, with `?assets=on` or `?assets=off` taking priority at page load.

For a standalone build, run `npm run build`. Serve the resulting `dist/` over HTTP. It contains the viewer controls and both scenarios for offline playback. TypeScript is the only npm development dependency.

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Use **Open replay** or drop a set of files anywhere in the window. To open a bundle by URL, serve a **copy** of the built files and a bundle from a private local directory and visit `/?bundle=review.vrfview.json.gz&assets=off`. The loader accepts same-origin HTTP(S) URLs and rejects redirects. Each build replaces `dist/`. Keep replay material outside the checkout and public web roots.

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

# Add verified views to an existing export.
vrfview-pack --export "$WORK/export" --tools "$VRFKIT/tools" \
  --out "$WORK/analysis.vrfview.json.gz"

# Export with checkpoints, pack, then remove the temporary export.
vrfview-pack --vrf "$WORK/input.vrf" --vrfkit "$VRFKIT/target/release/vrfkit" \
  --tools "$VRFKIT/tools" --out "$WORK/analysis.vrfview.json.gz"
```

- **Redaction is on by default.** Labels become `Player 1` through `Player N` in player-state order. The packer omits replay filenames, local paths, match IDs, raw player IDs, wire payloads and free text from the source manifest. `--no-redact` exposes available account subjects as labels. Keep those bundles private. Movement and match details can still identify a match even in a redacted bundle.
- **Movement defaults to 12 Hz bins.** The packer selects actual timestamps and preserves XYZ, yaw and pitch. `--hz 0` keeps all distinct finite timestamps after the ownership and parking filters.
- **Extra tools are optional.** `--tools` or `VRFKIT_TOOLS` executes trusted upstream extractors in isolated temporary directories. Use `vrfkit export "$WORK/input.vrf" --out "$WORK/export" --checkpoints` to supply checkpoint-dependent reports. See **More → Replay details** for coverage, rejected views and original counters. The packer never downloads or installs tools.
- **Output is strict JSON.** Choose `.json` or `.json.gz`. The default is `replay.vrfview.json.gz`. Output is replaced atomically only after encoding completes. Gzip headers contain neither a filename nor a timestamp.

## Browser imports

| Select together | What the viewer can recover |
| --- | --- |
| `*.vrfview.json` or `*.vrfview.json.gz` | The [v1 contract](docs/BUNDLE_SCHEMA.md), validated in a worker before playback. Gzip is detected by its magic bytes. |
| `manifest.json`, `events.ndjson` and `movement.ndjson` | Valplay projection with actor ownership, movement, server events, and supported property, shot and damage records. |
| `movement.jsonl` plus optional `events.jsonl`, `actors.jsonl`, `fields.jsonl` and `manifest.json` | Best-effort projection from vrfkit's schema and row envelopes. Without body ownership, each moving actor gets a separate anonymous label. |

The last two routes show **Partial replay** in the header. Open **More → Replay details** to inspect available layers, data quality and retained source metadata. Raw `.vrf` and `.parquet` files need the Python packer.

Generate the two interchange formats with the upstream tools when needed.

```sh
python "$VRFKIT/tools/to_valplay_bundle.py" "$WORK/export" -o "$WORK/valplay"
python "$VRFKIT/tools/export_jsonl.py" --export "$WORK/export" \
  --table movement --out "$WORK/movement.jsonl"
python "$VRFKIT/tools/export_jsonl.py" --export "$WORK/export" \
  --table events --out "$WORK/events.jsonl"
```

## Review a round

- **Round strip** shows the winner's side and result. The divider marks a side change. Attack is coral and defense is teal. Click an event, feed item or round to seek. Hover over the timeline to inspect a marker.
- **Events** opens with a summary of key moments. Filter by kills, Spike events, abilities or round. Choose **Combat** to seek to a specific shot or hit with millisecond precision. Damage, ammunition, headshots and wall penetration appear when recorded.
- **Clock** counts down the buy interval, shows elapsed live time and uses the recorded fuse after planting. Without a fuse sample, the post-plant clock shows elapsed time. The post-round clock counts down to the segment end.
- **Player cards** show the agent, role, player, weapon, credits, health, armor, ultimate and kills/deaths/assists. Hover for names and explanations. A dash means unknown. A shield icon with a dash identifies a known armor type whose remaining balance was never reported. The ultimate lights up for a recorded active interval or an explicit ready state. Click a card or map token to follow and use **Stop** to leave follow mode.
- **Display** groups map, player and combat options. Toggle **Map callouts** to see localized area and site names where space permits. The cones show facing direction and ignore walls.
- **Heatmap** toggles density. Its adjacent arrow opens filters for positions, kills or deaths, by player or side, for one round or the whole match. Position counts depend on the recording rate.
- **Draw** opens the floating tools for moving the map, freehand lines, arrows, circles and measuring distance or angle. Undo and clear apply to the current round. Drawings stay in memory until the replay is replaced.
- **Estimated maps** use movement occupancy and median elevation. Spawns use team positions. Recorded plants anchor sites, with P1, P2 and so on for unnamed clusters. The estimate cannot establish collision or visibility. Dashed effects have no recorded radius. Actor lifetimes can include setup or cleanup time.

| Shortcut | Action |
| --- | --- |
| Space | Play or pause |
| `[` / `]` | Step through movement timestamps |
| J / L | Jump five seconds backward or forward |
| ← / → | Previous or next round |
| 1–9 / 0 | Follow the corresponding roster slot |
| R / double-click | Reset camera |
| H | Toggle heatmap |
| Ctrl or Cmd + Z | Undo the last drawing |
| Esc / ? | Cancel or close / show shortcuts |

Playback supports 0.25×, 0.5×, 1×, 2×, 4× and 8×. The repeat button loops the current round. Scroll over the board to zoom around the pointer. Drag to pan. The scale bar is metric.

## Calibrate a map

Most game maps align automatically. Some Team Deathmatch maps have a minimap image with no usable coordinates. Choose **More → Align game minimap** and click two matching points on the estimated layout and on the downloaded image, in the same order. **Reset alignment** removes the fit. Only the six transformation coefficients persist in local storage. The image follows the same 24-hour cache policy as other game art.

### Bring your own image

1. Drop a PNG, SVG or WebP onto the viewer, or choose **More → Custom map image → Open PNG, SVG or WebP**. The local image overrides any fetched minimap. Use images you have permission to use.
2. Set opacity, rotate or mirror the image if needed. Board orientation controls turn or flip **all** world layers together.
3. Under **Align map image**, select two known points such as A and B, or leave **Pick on map** selected. Choose **Start alignment**. With manual anchors, click the two locations on the world board first.
4. Click their matching locations on the image in the **same order**. Choose widely separated points. The fit uses actual pixel aspect ratio and preserves the selected mirror orientation.
5. Use **Export JSON** to save the effective affine transform or **Import JSON** to restore one. The [calibration reference](docs/BUNDLE_SCHEMA.md#calibration) also describes multipliers and world bounds. IndexedDB stores local images and alignment by map URL or name. Unnamed maps stay in this session. **Remove saved image** deletes the saved override.

## Runtime imagery and rights

[Valorant-API](https://valorant-api.com/) is an unofficial data service. The viewer requests seven fixed public catalogues in `en-US` or `ko-KR`. It matches the replay to these records locally and uses only the matching PNGs from `media.valorant-api.com`.

| Catalogue | On screen |
| --- | --- |
| Maps | Localized name, minimap and projected area names. The map and labels share the [same transform](docs/BUNDLE_SCHEMA.md#calibration). |
| Playable agents | Portraits, role symbols, C/Q/E/X names and icons in the map, roster and event log. |
| Weapons | Kill feed silhouettes and names on cards and in the log. The item image is a fallback. |
| Gear | Light, heavy and regeneration shield icons. The v1 value `Plasma` maps to Regen Shield. |
| Game modes | The standard bomb mode emblem identifies Spike events when a dedicated item is unavailable. |
| [Mode equippables](https://valorant-api.com/v1/gamemodes/equippables) | A dedicated Spike would take precedence. The current catalogue contains only a tutorial Classic and a Golden Gun. |
| [Currencies](https://valorant-api.com/v1/currencies) | Only an exact match for in-match Creds can supply this icon. The current catalogue offers account currencies such as Kingdom Credits, so balances use text. |

Newly packed v1 bundles can identify the caster or agent behind a placed effect. A recorded slot takes priority over an unambiguous agent and effect match. Unidentified effects retain their observed area without a guessed icon. Earlier v1 bundles still play. Repack from an export to add missing caster links and observed ultimate durations.

Requests omit credentials and referrers. The provider can see the client's IP and the public assets requested. Replay data, player labels and custom images stay local. Where Cache Storage is available, reduced catalogues are keyed by language and language-neutral PNGs share their public URLs. Both refresh after 24 hours. An offline browser can reuse older entries. Without artwork, the viewer uses text labels, estimated terrain and recorded geometry. Clear site storage to remove the cache and local settings.

The original viewer controls, code and fictional scenarios are [Apache-2.0](LICENSE). Runtime game imagery belongs to Riot Games. **vrfview is an independent fan project. Riot Games does not endorse or sponsor it.** Review [Riot's Legal Jibber Jabber policy](https://www.riotgames.com/en/legal), especially its restrictions on apps, and obtain any required permissions before distributing a product using game imagery. This project grants no license to those assets. See [NOTICE.md](NOTICE.md).

## Development

| Area | Responsibility |
| --- | --- |
| `python/vrfview_bridge/` | Bounded Parquet reads, selected upstream reports, redaction and atomic packing |
| `src/model.ts`, `src/importers.ts` | Wire validation, gzip and streamed interchange imports |
| `src/playback.ts` | Typed movement buffers, binary search and seekable round state |
| `src/geometry.ts`, `src/terrain.ts`, `src/heat.ts` | World transforms, occupancy contours, elevation and density |
| `src/board.ts`, `src/drawing.ts` | Canvas renderer and per-round telestration |
| `src/assets.ts`, `src/catalog.ts`, `src/names.ts`, `src/map-controls.ts` | Runtime imagery, catalogue matching, local storage and calibration |
| `src/i18n.ts`, `src/controls.ts`, `src/details.ts` | Korean and English text, control groups, legend and replay information |
| `src/main.ts`, `src/hud.ts`, `web/` | Controls, accessibility, timeline and responsive layout |

```sh
npm run typecheck
npm test
npm run audit:privacy
CHROMIUM_PATH=chromium npm run test:browser
python -B -W error -m unittest discover -s python/tests -v
```

CI uses generated fixtures and local mock imagery in the production build. It runs the browser, TypeScript and bridge checks with PyArrow 15 and 27. After dependency installation these checks run offline.

### Live imagery verification

Run the separate network-enabled check with real Chromium and access to both Valorant-API hosts. Set `VRFVIEW_REPLAY` to a private, redacted five-on-five v1 match with a planted Spike, headshots, full positioning and recorded abilities. Omit it to run the Bind demo only. Set `VRFVIEW_SCREENSHOTS` to an external directory to save synthetic-only captures.

```sh
CHROMIUM_PATH=chromium VRFVIEW_REPLAY="$WORK/analysis.vrfview.json.gz" \
  VRFVIEW_SCREENSHOTS="$WORK/screenshots" npm run test:browser:live
```

Each replay and language starts in a fresh profile. The test checks live responses, compares decoded PNG pixels to the image sources painted on the board and displayed on cards, counts projected labels, and seeks to examples of each equipped weapon, shield tier and identifiable effect. It exercises playback, following, filters, tools and language changes while checking layout and browser errors. The temporary server binds only to loopback. The script prints aggregate counts and removes its profiles on exit.
