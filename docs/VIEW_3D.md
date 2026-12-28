# 3D tactical replay · 3D 전술 리플레이

## Quick start

Open a replay and select **3D** in the header. Try the [offline Foundry drill](http://127.0.0.1:4173/?demo=foundry&view=3d&assets=off) after starting `npm run dev`. The camera fits the match. Switching between **2D** and **3D** preserves the current frame, round, playback speed and selection. The timeline, kill feed, player cards and language switch work in either view.

| Control | Action |
| --- | --- |
| **O** · Orbit | Drag to rotate. Right-drag or Shift + drag to pan. Use the wheel or pinch to zoom. Click a capsule, badge or roster card to follow. |
| **D** · Director | Automatically frame the Spike carrier, nearby duels and post-plant action. Press D again, drag or zoom to take over from the current shot. In Free cam, D strafes right, so use the Director button. |
| **Presets** | Choose Overview or an available A, B or C site. The camera uses calibrated plant zones first and recorded plant positions for missing sites. |
| **G** · Free cam | Drag to look around. Move with WASD. E or Space rises, Q or C descends, Shift accelerates. Use the play button while Space controls flight. |
| **I** · POV | Follow the selected player, or the first available player if none is selected. Double-clicking a player also opens POV. **T** switches between eye and shoulder views. Death or a missing pose returns to Orbit. |
| **R** · Reset | Stop following and refit the scene. |
| **?** · Help | See camera controls, keyboard shortcuts and the map guide. |

On small screens, tap the gear to switch from camera controls to display controls. Use the back arrow to return. Seeking during Director mode immediately reframes the new moment. Presets and camera tracking respect reduced motion.

**Zones** toggles plant pads, site beacons and spawn barriers together. Barriers fade over the first half-second of live play. With a calibrated multi-level model, use the **All floors** selector to hide architecture above a floor. For example, **Floor 2** keeps floors 1 and 2 visible. Return to **All floors** to restore the usual cutaway. The top floor needs no extra cut. Players and effects keep their recorded heights.

**Cutaway** hides tall collision ceilings and deep pits when they would obscure the playable area. Turn it off in Orbit or Free cam to inspect the full model and clear any floor slice. POV uses the complete scene. **Sightlines** show recorded aim. The rays and **3D labels** are spectator aids and can reveal information beyond a player's actual field of vision. Turn them off for an unobstructed view. Switch to **2D** for drawings, heatmaps and image alignment.

Without a GLB, the floor uses the same normalized minimap transform as the 2D board. With artwork unavailable, the grid and height bands summarize recorded paths. Vertical lines connect elevated players to the reference floor. The grid cannot establish where unseen walls or walkable surfaces are.

## 한국어 사용법

리플레이를 열고 상단에서 **3D**를 선택하세요. `npm run dev`로 실행한 뒤 [오프라인 파운드리 데모](http://127.0.0.1:4173/?demo=foundry&view=3d&assets=off&lang=ko)로 시작할 수 있습니다. **2D**와 **3D**를 전환해도 재생 시점, 라운드, 재생 속도와 선택한 플레이어가 유지됩니다. 타임라인과 킬 피드로 장면을 이동하거나 시청 중 언어를 바꿀 수 있습니다.

| 조작 | 사용 방법 |
| --- | --- |
| **O** · 오빗 | 드래그하면 회전합니다. 마우스 오른쪽 버튼이나 Shift를 누른 채 드래그하면 이동합니다. 휠이나 두 손가락으로 확대·축소하세요. 플레이어, 라벨 또는 선수 카드를 클릭하면 해당 플레이어를 따라갑니다. |
| **D** · 자동 연출 | 스파이크 운반자, 교전, 설치 후 상황을 자동으로 따라갑니다. D를 다시 누르거나 드래그하거나 확대·축소하면 현재 구도에서 직접 조작할 수 있습니다. 자유 시점에서는 D로 오른쪽으로 이동하므로 자동 연출 버튼을 사용하세요. |
| **프리셋** | 전체 보기 또는 A, B, C 지점 중 하나를 선택합니다. 맵 보정 정보에 없는 지점은 리플레이에 설치 위치가 기록된 경우에만 표시됩니다. |
| **G** · 자유 시점 | 드래그로 둘러보고 WASD로 이동합니다. E나 Space로 상승하고 Q나 C로 하강합니다. Shift를 누르면 빨라집니다. Space가 상승 키로 동작하므로 재생·일시정지는 재생 버튼을 사용하세요. |
| **I** · 플레이어 시점 | 선택한 플레이어의 시선을 따라갑니다. 선택한 사람이 없으면 시점 정보가 있는 첫 생존자를 보여 줍니다. 플레이어를 더블 클릭해도 됩니다. **T**로 1인칭과 숄더뷰를 전환합니다. 사망하거나 위치 기록이 끊기면 오빗으로 돌아갑니다. |
| **R** · 카메라 초기화 | 추적을 해제하고 맵을 화면에 맞춥니다. |
| **?** · 도움말 | 3D 조작법, 단축키와 지도 기호를 확인합니다. |

화면이 좁을 때는 톱니바퀴를 눌러 표시 설정을 열고 뒤로 화살표를 눌러 카메라 조작으로 돌아갑니다. 자동 연출 중 타임라인을 이동하면 새 장면에 맞춰 카메라가 즉시 이동합니다.

**3D 맵 불러오기 (.glb)**를 누르거나 창에 파일을 끌어다 놓으세요. 맵 목록과 좌표 변환은 `maps-manifest.json`, 지점과 층 정보는 `map-calibration.json`, 스킬 크기는 `ability-specs.json`으로 불러옵니다. 필요한 파일만 따로 추가해도 됩니다. **3D 맵 지우기**를 누르면 미니맵 또는 기록된 위치를 바탕으로 추정한 고도 격자로 돌아갑니다. 수직선은 기준 바닥과의 높이 차이를 나타냅니다.

**전술 구역**으로 스파이크 설치 구역과 지점 표시, 구매 단계 차단벽을 켜고 끕니다. 차단벽은 라운드 시작 후 0.5초에 걸쳐 사라집니다. 층 정보가 있는 3D 맵에서는 **모든 층** 메뉴에서 층을 고르면 그 위층 구조물이 숨겨집니다. **모든 층**을 다시 선택하면 기본 단면으로 돌아갑니다. **단면 보기**를 끄면 맵 전체가 보입니다. 1인칭 시점에서는 층을 잘라내지 않습니다.

**시야선**은 기록된 조준 방향을 표시합니다. **3D 라벨**은 벽 너머에도 보일 수 있습니다. 두 표시 모두 관전용이며 실제 시야를 판정하지 않습니다. 점선 원은 참고용 범위입니다. 그림, 히트맵과 이미지 맞춤은 **2D**에서 사용하세요. 외부 이미지 요청 없이 사용하려면 `?assets=off`를 추가하세요. 같은 출처의 맵 폴더도 검색하지 않으려면 `?assets=off&maps3d=off`를 사용합니다.

## Loading a map

- **Local files** · Select **Load 3D map (.glb)** or drop a GLB on the open replay. Include `maps-manifest.json` to use a custom transform, match one of several GLBs or validate file metadata. A manifest can be selected first or added to a matching file afterward. Local files are read in the browser. A failed replacement keeps the last working model. **Clear 3D map** removes the model and associated metadata.
- **Optional measurements** · Select or drop `map-calibration.json` for plant zones, barriers and floors, and `ability-specs.json` for measured ability dimensions. Each file is optional and limited to 2 MiB. You can add either before or after the GLB, or use them on the reference floor. A bad file leaves the other document and the last usable measurements in place.
- **Private local server** · Copy the built viewer into a separate private directory. Serve your own authorized map pack at `./maps-3d/` alongside the viewer files. A normal build includes an empty catalogue at this path. Replace that catalogue in the private copy. Each build recreates `dist/`. Keep original models outside the checkout and public web roots.
- **Alternative directory** · Use a same-origin directory such as `?view=3d&maps3d=./local-models/` or `?view=3d&maps3d=/models/`. Subpath hosting is supported. URLs must use HTTP(S) with no credentials, query or fragment. The loader omits credentials and referrers and rejects redirects. Multiple-map recordings skip discovery.
- **Automatic metadata** · Only a matching model entry triggers automatic requests for both JSON files in the pack's sibling `metadata/` directory. Empty and unrelated catalogues trigger none. For a model-only pack, add `&cal=off` to suppress these requests. Use `&cal=./measurements/` for a different directory or `&cal=./measurements/map-calibration.json` for one file. An explicit same-origin URL works even with `&maps3d=off`. A single file named `ability-specs.json` loads ability dimensions.
- **Offline** · `?assets=off` disables external artwork. Local modules, the optional same-origin pack and an explicitly selected same-origin replay still work. Add `&maps3d=off` to skip the pack lookup entirely. Dropped files continue to work. `?view=2d` is the default and loads no 3D code, WebGL context or catalogue.

A local setup can use this layout. The included file names are examples.

```text
private-viewer/
  index.html
  main.js
  …other files from dist/
  view3d/
  tactical3d/
  calibration/
  maps-3d/
    maps-manifest.json
    Workshop.glb
  metadata/
    map-calibration.json
    ability-specs.json
```

The viewer ships no proprietary models or imagery. Runtime icons, portraits and minimaps follow the existing [imagery policy](../README.md#runtime-imagery-and-rights). Keep extracted data and private recordings out of version control.

## Manifest and coordinates

This synthetic example shows the full default transform. Only `maps` and each entry's `mapCode`, `displayName` and `file` are required.

```json
{
  "transformFromUeCm": {
    "matrix": [
      [0.01, 0, 0, 0],
      [0, 0, 0.01, 0],
      [0, -0.01, 0, 0],
      [0, 0, 0, 1]
    ]
  },
  "maps": [
    {
      "mapCode": "Foundry",
      "displayName": "Foundry",
      "file": "Workshop.glb",
      "ueBoundsCm": { "min": [-5000, -7500, 0], "max": [5000, 7500, 800] },
      "gltfBoundsM": { "min": [-50, 0, -75], "max": [50, 8, 75] },
      "referencePointsUeCm": [
        { "name": "Site A", "positionUeCm": [1200, -3200, 50], "gltfM": [12, 0.5, 32] }
      ]
    }
  ]
}
```

The loader matches the internal map code first, then a unique normalized display name. File paths are relative to the pack directory. An entry may supply `bytes`, `triangles` and a 64-digit hexadecimal `sha256`. The worker checks each supplied value. SHA-256 uses Web Crypto and requires HTTPS or localhost.

The manifest uses **rows** multiplying a column vector `[X,Y,Z,1]`. A per-map `transformFromUeCm` replaces the top-level matrix. An array of four rows works directly. A flat 16-element array follows glTF column order. In the absence of either matrix, Unreal centimetres map to glTF metres as `[X/100,Z/100,-Y/100]`, with no origin shift. For yaw and pitch in radians the UE forward vector is `[cos(yaw) cos(pitch), sin(yaw) cos(pitch), sin(pitch)]`. Directions use the matrix's linear part with `w=0` and are normalized. This avoids adding a translation to a direction or applying the transform twice.

Optional paired `gltfM` references must agree within 2 cm. The viewer warns if projected references fall outside the decoded model bounds. Site A/B/C references label the map when there is room. An in-bounds reference alone cannot prove floor contact or rule out a mirrored axis.

The calibrated layer, Director and presets use the default UE-to-glTF transform. A different matrix keeps the original matrix-aware rendering path, including player controls and optional site references.

## Reading the reconstruction

- Player poses come from the shared replay clock and use the same angular interpolation and discontinuity handling as 2D. Standing capsules are 180 cm tall with a 40 cm radius. Eye height is 165 cm above the feet.
- Some native recordings track the capsule origin about 100 cm above the feet. The viewer checks up to 80 recorded firing origins against fresh player poses. With at least 12 pairs and at least 60% at the observed +76 or +58 cm offsets within 3 cm, it treats the track as capsule-centred. Synthetic and unconfirmed tracks use the recorded Z as the feet. This affects actor placement only. Coordinates, recorded hits and map geometry stay unchanged. The renderer never snaps players to a surface.
- A recorded radius takes priority over extracted measurements, replay references, matched `specKey` catalogue values and generic display sizes, in that order. Smoke uses a full sphere. Inside a smoke, POV gains a translucent tint. Dashed smoke or area outlines indicate a radius without a direct observation. The 35 m Spike blast outline is a visual reference.
- Ribbons join recent motion samples from moving abilities, summons and the Spike. They fade after 720 ms, skip long gaps and teleports, and exclude targeting cursors. Clocks use recorded event end times. The HUD gives priority to the selected player and Spike and omits labels that do not fit.
- XY-only wall paths and patches use nearby model surfaces when available, otherwise their event height or a reference level. The renderer cannot recover missing heights, infer exact visibility or simulate collisions from the recording.
- Static collision maps may omit decorations, moving doors or walkable surfaces. The shoulder camera and free flight can intersect geometry. A hidden or clipped head can still have a spectator badge. Clear or replace the map if the replay and model come from different revisions.

## Supported files and troubleshooting

The reader implements a static subset of the [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html). Use a self-contained GLB v2 with one embedded BIN chunk and uncompressed TRIANGLES. The selected scene supports node matrices or translation, quaternion rotation and scale. Positions and optional normals use float VEC3. Missing normals produce flat faces. Indices may be unsigned 8-, 16- or 32-bit, or omitted. Interleaved strides, float or normalized unsigned 8-/16-bit VEC3/VEC4 colors, base color factors, double-sided surfaces and OPAQUE, MASK and BLEND modes are supported. Transparent tactical meshes draw after the blended scene with depth testing enabled. Intersecting translucent surfaces can still show ordering artifacts.

Textures and animation clips are ignored. External buffers, compressed geometry, required extensions, sparse accessors, skins and morph targets are unsupported. Export a static mesh with vertex or material colors. The parser limits manifests to 1 MiB, GLBs to 256 MiB, JSON chunks to 16 MiB and decoded vertex/index data to 384 MiB. Scenes are limited to 8 million triangles, 200,000 rows per object table, 200,000 primitive instances and 8,192 batches. GPU memory may impose a lower limit. A worker parses the scene and transfers typed arrays to the renderer.

If WebGL 2 is unavailable or initialization fails, continue in 2D. A lost context pauses 3D drawing while the timeline remains usable. On restoration the renderer rebuilds resources from the current scene and restores the selected floor. Returning to 2D releases the map buffers and keeps the current file, optional entry and validated measurements for this replay. Opening another replay discards that selection.

Run `npm test` for generated binary fixtures, coordinate checks and replay geometry tests. Run `npm run test:browser:3d` with Chromium or set `CHROMIUM_PATH`. The offline integration check uses software WebGL with a generated model and sidecars. It exercises camera controls, seeking, smoke tint, zones, floor slicing, KO/EN layout, resource release, context recovery and unsupported-browser fallback.
