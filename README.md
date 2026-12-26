# vrfview

A 2D tactical replay viewer for [vrfkit](https://github.com/yakisoba0728/vrfkit). Open a local match, follow a player, inspect a fight or draw a route on a round. The browser renders the replay using TypeScript and Canvas 2D. There is no replay backend.

**Try the demo first.** Foundry is an original 26-round scenario with ten fictional players, three sites, a side swap and overtime. It opens paused during a post-plant. Press **Space** to play, **H** to compare density and **?** for controls. The scenario is generated locally from source. Choose **Data → Download Foundry demo** for a portable v1 file.

## Run the viewer

Use Node.js 22 or newer, npm and Python 3. A modern browser with module workers, Canvas 2D and native gzip decompression is recommended.

```sh
npm ci
npm run dev
```

Open [the viewer on localhost](http://127.0.0.1:4173/). For **zero external requests from the first page load**, open [the offline vector view](http://127.0.0.1:4173/?assets=off). Otherwise runtime imagery is enabled by default. Switch it under **Map → valorant-api.com assets**. The toggle persists in this browser. A query override takes precedence at page load.

For a standalone build, run `npm run build`. Serve the resulting `dist/` over HTTP. It contains every script, style, symbol and demo path needed for offline vector playback. TypeScript is the only npm development dependency.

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
- **Extra tools are optional.** `--tools` or `VRFKIT_TOOLS` executes trusted upstream extractors in isolated temporary directories. Use `vrfkit export "$WORK/input.vrf" --out "$WORK/export" --checkpoints` to supply checkpoint-dependent reports. Rejected, missing and unavailable views appear under **Data**. The packer never downloads or installs tools.
- **Output is strict JSON.** Choose `.json` or `.json.gz`. The default is `replay.vrfview.json.gz`. Output is replaced atomically only after encoding completes. Gzip headers contain neither a filename nor a timestamp.

## Browser imports

| Select together | What the viewer can recover |
| --- | --- |
| `*.vrfview.json` or `*.vrfview.json.gz` | The [v1 contract](docs/BUNDLE_SCHEMA.md), validated in a worker before playback. Gzip is detected by its magic bytes. |
| `manifest.json`, `events.ndjson` and `movement.ndjson` | Valplay projection with actor ownership, movement, server events, and supported property, shot and damage records. |
| `movement.jsonl` plus optional `events.jsonl`, `actors.jsonl`, `fields.jsonl` and `manifest.json` | Best-effort projection from vrfkit's schema and row envelopes. Without body ownership, each moving actor gets a separate anonymous label. |

The last two routes show **Partial** in the header. Select the map name or the database icon for layer availability, diagnostic counts and the retained source metadata. Raw `.vrf` and `.parquet` files need the Python packer.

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
- **Events** opens with a summary of key moments. Filter by kills, spike, utility or round. Choose **Combat** to seek to a specific shot or hit with millisecond precision. Damage, ammunition, headshots and wall penetration appear when recorded.
- **Clock** counts down the buy interval, shows elapsed live time and uses the recorded fuse after planting. Without a fuse sample, the post-plant clock shows elapsed time. The post-round clock counts down to the segment end.
- **Player cards** show agent, callsign, kills/deaths/assists, weapon, credits, observed health, armor and ultimate points. A dash means unknown. An H, L or P beside the shield means Heavy, Light or Plasma ownership without a reported balance. Click a card or marker to follow. Dragging or zooming releases the camera.
- **Layers** controls trails, view cones, labels, utility, firing, damage, objectives, deaths and drawings. Heatmaps count position samples, killer positions or victim positions. Filter by player or side and compare the current round with the whole match. Colors are relative to the selected data. These are sample counts, not exact dwell times.
- **Drawing toolbar** offers pan, pen, arrow, circle with radius, and a distance and angle ruler. Undo and clear affect the current round. Drawings stay in memory until the replay is replaced.
- **Inferred terrain** is an estimate based on movement occupancy and median elevation. Spawns use team positions. Observed plant locations anchor site labels. Unnamed plant clusters use P1, P2 and so on. The outline is unsuitable for collision or visibility checks. Dashed utility symbols have no reported physical radius. Actor lifetimes can include setup or cleanup time.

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

Playback supports 0.25×, 0.5×, 1×, 2×, 4× and 8×. The repeat button loops the current round. Scroll over the board to zoom around the pointer. Drag to pan. The scale bar is metric and pointer coordinates are Unreal centimetres.

## Calibrate a local map

1. Drop a PNG, SVG or WebP onto the viewer, or choose **Map → Open PNG, SVG or WebP**. The local image overrides any fetched minimap. Use images you have permission to use.
2. Set opacity, rotate or mirror the image if needed. Board orientation controls turn or flip **all** world layers together.
3. Under **Two-point calibration**, select two known anchors such as A and B, or leave **Pick on board** selected. Choose **Calibrate image**. With manual anchors, click the two locations on the world board first.
4. Click their matching locations on the image in the **same order**. Choose widely separated points. The fit uses actual pixel aspect ratio and preserves the selected mirror orientation.
5. Use **Export JSON** to save the effective affine transform or **Import JSON** to restore one. The [calibration reference](docs/BUNDLE_SCHEMA.md#calibration) also describes multipliers and world bounds. IndexedDB stores local images and alignment by map URL or name. Unnamed maps stay in this session. **Remove local map** deletes the saved override.

## Runtime imagery and rights

The optional [Valorant-API](https://valorant-api.com/) loader fetches fixed map, playable-agent and weapon catalogues. It matches map URLs, display names and internal character names locally, then requests only the corresponding media from `media.valorant-api.com`. Requests omit credentials and referrers. The provider can see the client IP and which public assets were requested. No replay, credentials, local image or player label is uploaded.

Cache Storage retains reduced catalogues and icons where available. Catalogues refresh after 24 hours with a stale-cache fallback. The vector board renders immediately and remains usable without access to the API. Turning assets off stops remote loading and hides downloaded imagery. Clear site storage to discard cached assets and local settings.

The original vrfview code, vector symbols and synthetic scenario are [Apache-2.0](LICENSE). Runtime-loaded game imagery via valorant-api.com belongs to Riot Games. **vrfview is an independent fan project, not endorsed or sponsored by Riot Games.** Review [Riot's Legal Jibber Jabber policy](https://www.riotgames.com/en/legal), especially its restrictions on apps, and obtain any required permissions before distributing a product using game imagery. This project grants no license to those assets. See [NOTICE.md](NOTICE.md).

## Development

| Area | Responsibility |
| --- | --- |
| `python/vrfview_bridge/` | Bounded Parquet reads, selected upstream reports, redaction and atomic packing |
| `src/model.ts`, `src/importers.ts` | Wire validation, gzip and streamed interchange imports |
| `src/playback.ts` | Typed movement buffers, binary search and seekable round state |
| `src/geometry.ts`, `src/terrain.ts`, `src/heat.ts` | World transforms, occupancy contours, elevation and density |
| `src/board.ts`, `src/drawing.ts` | Canvas renderer and per-round telestration |
| `src/assets.ts`, `src/map-controls.ts` | Runtime imagery, local storage and calibration |
| `src/main.ts`, `src/hud.ts`, `web/` | Controls, accessibility, timeline and responsive layout |

```sh
npm run typecheck
npm test
npm run audit:privacy
CHROMIUM_PATH=chromium npm run test:browser
python -B -W error -m unittest discover -s python/tests -v
```

Tests use generated fixtures. Browser tests intercept external imagery requests with local mock responses. They use the production build and a temporary profile. Set `VRFVIEW_SCREENSHOTS` to an external directory for synthetic-only captures. CI checks the browser, TypeScript and bridge against PyArrow 15 and 27. Network access is only needed to install dependencies for these tests.
