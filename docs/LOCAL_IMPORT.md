# Local replay conversion · 로컬 리플레이 변환

## Open a replay

Run `npm ci` and `npm run dev`, then open [the local viewer](http://127.0.0.1:4173/). Use **Open replay** or drop one original `.vrf` anywhere in the window. Remove any outer gzip wrapper first. Compression inside the recording is supported. Raw URLs and mixed selections are refused. For 48–256 MiB, choose **Continue** to confirm the memory cost. More than 256 MiB requires a native export. Playback and drawing remain available. **Cancel** or **Escape** stops the import immediately. While Help is open, the first Escape closes Help. A new import or demo supersedes the previous job.

The viewer never uploads the file or saves it to browser storage. Each direct import starts with online artwork off. Use `?assets=off` at launch to override a saved artwork preference on the initial demo too. If you enable artwork, the image service can see which language, maps and character images you request. Only local player numbers cross the direct import boundary. Movement patterns, map and outcomes can still make a match recognizable. Keep the file and any exports private.

**Partial replay** indicates the native 12 Hz projection of the main stream. The decoder skips checkpoints. **More → Replay details** lists coverage and reset observations. Checkpoint exports and trusted reports can provide additional equipment, effect geometry and map targeting. If the decoder is disabled, the browser denies compilation or a resource limit is reached, convert locally in a UTF-8 terminal. Use a new destination in a private directory.

```sh
vrfkit vrfview input.vrf --sample-hz 12 > replay.vrfview.json
```

Open the JSON only after successful completion. This command requires a local vrfkit build with the native viewer projection. Unsupported versions, damaged data or encryption can also prevent native conversion.

## 리플레이 열기

**리플레이 열기**를 누르거나 원본 `.vrf` 파일 하나를 창에 놓으세요. 외부 `.gz` 압축은 먼저 풀어야 합니다. 리플레이 자체의 내부 압축은 지원합니다. 원격 주소와 여러 파일의 혼합 선택은 허용하지 않습니다. 48–256 MiB 파일은 **계속**을 눌러야 진행합니다. 256 MiB를 초과하면 로컬 명령으로 먼저 변환하세요. 변환 중에도 기존 경기 재생과 그리기가 가능합니다. **취소** 또는 **Esc**로 작업을 중단하면 기존 경기와 그림이 유지됩니다. 도움말이 열려 있으면 첫 번째 Esc로 도움말이 닫힙니다.

파일은 기기 안에서 처리하며 브라우저 저장소에 저장하지 않습니다. 원본 파일을 직접 열 때마다 온라인 이미지는 꺼집니다. 이전에 이미지를 켠 적이 있어도 `?assets=off`로 열면 첫 데모 화면부터 외부 이미지 요청이 없습니다. 온라인 이미지를 켜면 이미지 제공처에서 언어, 맵, 요원 등의 요청을 볼 수 있습니다. 직접 열기에서는 이름을 플레이어 번호로 바꿉니다. 이동 경로와 경기 결과 등으로 경기나 사람을 알아볼 수도 있으므로 원본과 내보낸 자료를 비공개로 관리하세요.

직접 열기는 체크포인트를 건너뛰고 주 데이터의 이동 기록을 12 Hz로 추립니다. **설정·정보 → 데이터 정보**에서 기록 범위와 위치 초기화 내역을 확인하세요. 체크포인트를 포함한 내보내기와 신뢰할 수 있는 분석 도구를 함께 사용하면 장비, 효과 범위와 맵 지정 정보를 더 볼 수 있습니다. 디코더가 없거나 브라우저 정책 또는 자원 한도 때문에 열리지 않을 때는 위 명령을 비공개 폴더에서 새 출력 파일 이름으로 실행하세요. 정상적으로 변환된 경우에만 생성된 JSON을 여세요. 손상된 파일, 암호화된 파일과 지원되지 않는 버전은 로컬 명령으로도 열리지 않을 수 있습니다.

## Bundled decoder and overrides

Both `npm run build` and `npm run dev` verify and install the offline `@vrfkit/browser` package in `vendor/vrfkit-wasm/`. It was built from vrfkit `1c1d9609` (`v0.11.0`) with the upstream `crates/vrfkit-wasm/build.py` release pipeline. The SHA-256 of its `build.json` is pinned in [scripts/decoder.mjs](../scripts/decoder.mjs). Building the viewer needs no Rust toolchain or decoder download.

Use `VRFVIEW_WASM_DISABLE=1 npm run build` for an explicitly decoder-free distribution with a local CLI fallback. To override the bundled package, supply **both** a trusted, unpacked package and an independently reviewed manifest digest. Check its producer revision and leave `VRFVIEW_WASM_DISABLE` unset. A partial override or invalid package fails before replacing `dist/`.

```sh
export VRFVIEW_WASM_DIR="$WORK/pkg"
export VRFVIEW_WASM_BUILD_SHA256="$REVIEWED_BUILD_DIGEST"
npm run build
```

The build verifies the allowlisted package files, checksums, toolchain, ABI, policy, declarations and license notices before replacing `dist/`. It generates a local façade with static imports from `./wasm/vrfkit_wasm.js` and installs the matching `./wasm/vrfkit_wasm_bg.wasm`. Serve the complete distribution, including `licenses/vrfkit/`, atomically under the desired HTTP(S) prefix. Revalidate these stable URLs on each deployment. Use JavaScript MIME types for modules and `application/wasm` for the binary. Never point the loader at a converter service. The viewer imports the façade only in the decoder worker after admission, confirmation and a bounded prefix read. Ordinary startup, JSON, gzip and table imports do not request it.

The page requires same-origin module workers. If the server sets a worker response policy, use this policy for `wasm-drop/decode-worker.js`.

```http
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'; base-uri 'none'
X-Content-Type-Options: nosniff
```

For `wasm-drop/validate-worker.js`, use `default-src 'none'; script-src 'self'; connect-src 'none'`. No shared memory, cross-origin isolation, service worker or background conversion service is required.

## 내장 디코더 배포

`npm run build`와 `npm run dev`는 저장소에 포함된 `@vrfkit/browser`를 자동으로 검증하고 설치합니다. Rust 설치나 디코더 다운로드가 필요 없습니다. 다른 빌드를 사용하려면 검토한 패키지 경로와 별도로 확인한 `build.json`의 SHA-256 값을 위 두 환경 변수에 함께 지정하세요. 디코더를 제외하려면 `VRFVIEW_WASM_DISABLE=1 npm run build`를 실행하세요.

`dist/` 전체를 같은 경로 아래에 함께 배포하고 변경된 파일은 다시 검증하도록 설정하세요. HTTP(S)에서 모듈은 JavaScript로, 바이너리는 `application/wasm`으로 제공하세요. 워커 응답에 보안 정책을 지정한다면 위 디코더 전용 정책을 사용하고 검증 워커의 네트워크 요청은 차단하세요. 초기 화면과 일반 JSON, gzip, 표 가져오기에서는 디코더를 요청하지 않습니다.

## Execution limits and tests

The decoder may need several hundred MiB of memory. It reads a nameless Blob in ranges up to 256 KiB, checks linear memory at 240 MiB and uses a module with a 256 MiB maximum. The old match, browser heap and installation are separate. Evidence and movement have independent progress percentages. Timeout budgets are 30 seconds for loading, 180 seconds for decoding, 10 seconds for handoff and 60 seconds for validation. Background tabs can delay timers.

Only a complete, separate JSON buffer of at most 48 MiB can cross the private worker channel. The decoder terminates before the validation worker parses the bytes. It checks the public v1 contract, the stricter native allowlist and counts. Limits include 64 players, 256 rounds, 384,000 retained positions, 4,096 reset gaps, 128,000 state changes, 131,072 events and 16,384 loadouts. No truncated match is installed.

Run `npm test` and `npm run test:browser:wasm`. Chromium tests the bundled decoder with generated plain and compressed streams, checks the exact JSON bytes against a native 12 Hz baseline before transfer, then checks the validated bundle and playback. It also exercises failure, cancellation, storage, rendering and cold-load limits. Run `VRFVIEW_WASM_DISABLE=1 npm run test:browser:wasm` to check a decoder-free build.

For an independent run, set `VRFKIT_SYNTH_DIR` to the temporary output of vrfkit-wasm’s synthetic contract tests. Include `plain.bin` and `stored.bin` plus their matching `.json` outputs from `vrfkit vrfview --sample-hz 12`. The suite also checks `at-limit.bin` with its native JSON and rejects `order-limit.bin` when supplied. Keep this directory outside the HTTP root and remove it afterward.

브라우저 변환에는 수백 MiB의 메모리가 필요할 수 있습니다. 두 단계의 진행률은 각각 따로 표시합니다. 디코더가 완성한 최대 48 MiB의 JSON은 워커 사이에서만 전달됩니다. 디코더를 종료한 뒤 검증 워커가 형식, 익명 처리, 항목 수와 한도를 검사합니다. 한도를 넘거나 검증에 실패하면 기존 경기를 유지합니다. 실제 패키지를 검증할 때는 위 테스트에서 합성 자료만 사용하고 비공개 임시 폴더를 검사 후 삭제하세요.
