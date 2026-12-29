# Coaching and recorded evidence · 경기 분석과 관측 기록

## Review a match

Open a bundle or the demo, then choose **More → Review**. Coaching works from the available core recording. **More → Recorded evidence** opens separately when the file carries additional evidence or a reader warning.

1. In **Filters and map**, select rounds, team, side and player. The side is evaluated afresh for each round. Choose **Apply filters**. With **Display → Hide future round winners**, the summary includes earlier rounds and the current round only once its result is revealed. A rewind clears results that no longer qualify.
2. Choose positions, kills, deaths, opening fights, plants, utility placements or **Recorded coverage**. Density is relative to this selection and depends on sampling. Coverage counts a cell once per round across overlapping measured smoke and ground effects. Unknown geometry contributes no area. Pause and select a populated cell to jump to its first record.
3. Open **Economy and streaks** to inspect 16 rows at a time. Zero is a measured value. A dash marks missing information. Equipment estimates require complete loadouts and a common shop price basis. Carried items count toward replacement value. A change in value cannot establish spending or who paid.
4. Open **Trades**. A reply requires one attributable loss, an opposing kill and a strictly positive delay of at most 5,000 ms. Incomplete observation windows stay out of the rate. Select a fight and use **3s before** to replay its lead-in. Facing and relative bearing use supported poses. Walls, cover and visibility remain unknown.
5. In **Results and comparison**, use **Pin as A**, change the selection, then read B − A in percentage points where both samples support it. To carry A across one load, choose **Keep A for the next file only**. Choose the new player separately for an individual comparison.

**Open comparison A · JSON** accepts one local, plain UTF-8 `vrfkit.compare` v1 document up to 16 KiB. Imported comparisons are unavailable while results are hidden. A team win-rate difference needs a complete verified match report, compatible build, perspective, side and denominators. Gameplay-only baselines display counts because the native bundle lacks the necessary round-start evidence.

**Save anonymous totals · JSON** exports the aggregate scope and counts. This file has a different schema from a comparison baseline. **View code and frame** lets you preview a local view or save an art-free 1440 × 810 PNG of the filtered, paused board. The PNG omits labels, portraits, map imagery and drawings. Positions and statistics can still identify a match.

To include a measured wall path, select it in **Recorded evidence** and open the frame preview while paused. The preview uses only points through the current time, up to 2,048. It omits longer paths and paths outside the player, team or side filter. Seeking or resuming playback clears the selection. Death alarms, last-seen reports and projectile paths stay out of frame exports.

A view code starts with `#review=1&` and fits within 1,800 characters. Open the same replay independently. Check the round, preview the settings and choose **Apply view**. A code cannot verify or fetch a replay, change the recipient's reveal preference or identify the selected player. Including your drawings requires separate consent. At most six strokes and 64 points fit, at 25 cm precision. Anyone with the code can read the included drawings.

## 경기 분석 사용법

번들이나 데모를 열고 **설정·정보 → 경기 분석**을 누르세요. 기본 기록만 있어도 분석할 수 있습니다. 추가 정보나 읽기 경고가 있는 파일에서는 **설정·정보 → 관측 기록**을 열 수 있습니다.

1. **필터와 지도**에서 라운드, 팀, 공수, 플레이어를 선택하고 **필터 적용**을 누르세요. 공수는 라운드별로 판단합니다. **표시 설정**에서 이후 승패를 숨기면 이전 라운드와 결과가 공개된 현재 라운드만 집계합니다. 되감으면 아직 공개되지 않은 결과를 지웁니다.
2. 위치, 처치, 사망, 첫 교전, 설치, 스킬 전개 위치나 **기록된 효과 범위**를 선택하세요. 밀도는 선택한 범위와 기록 빈도에 따라 달라집니다. 실측 연막과 지면 효과가 겹쳐도 한 칸은 라운드마다 한 번만 셉니다. 범위를 모르는 효과는 면적에서 제외합니다. 일시 정지하고 값이 있는 칸을 누르면 첫 기록으로 이동합니다.
3. **경제 상황과 연승·연패**는 한 쪽에 16행씩 표시합니다. 0은 관측값이며 대시는 알 수 없는 값입니다. 완전한 장비 기록과 동일한 가격 기준이 있을 때만 장비 가치를 비교합니다. 이전 라운드부터 보유한 장비도 포함하므로 구매 금액이나 비용을 낸 사람은 알 수 없습니다.
4. **트레이드 분석**에서 최초 사망과 상대 처치가 명확하게 연결되고 시간 차이가 0보다 크며 5초 이내인 경우를 확인하세요. 관측 시간이 부족하면 비율에서 제외합니다. 교전을 선택하고 **3초 전부터**를 누르면 직전 상황을 다시 봅니다. 기록에 근거한 방향과 상대 방위각을 표시하며 시야와 엄폐 여부는 판단할 수 없습니다.
5. **결과와 비교**에서 **비교 기준 A로 설정**을 누른 뒤 선택 조건을 바꾸면 비교할 수 있는 비율에 한해 B − A를 퍼센트포인트로 표시합니다. 다음 경기로 기준을 유지하려면 **다음 파일 한 번만 비교 기준 A 유지**를 선택하세요. 개인 비교에서는 새 경기의 플레이어를 다시 지정합니다.

**비교 기준 A 열기 · JSON**은 로컬 UTF-8 `vrfkit.compare` v1 파일 한 개를 받습니다. 압축하지 않은 16 KiB 이하의 파일이어야 합니다. 이후 승패를 숨기는 동안에는 가져온 기준을 사용할 수 없습니다. 팀 승률 차이는 완전한 경기 보고서와 검증된 결과가 있고 빌드, 관점, 공수와 분모 조건이 일치할 때 계산합니다. 게임플레이 기반 파일에는 필요한 라운드 시작 근거가 없어 집계만 표시합니다.

**익명 집계 저장 · JSON 형식**으로 선택 범위와 집계값을 저장합니다. 비교 기준 파일과 형식이 다릅니다. **보기 코드 및 화면 저장**에서 일시 정지한 지도를 1440 × 810 PNG로 저장할 수 있습니다. 이름, 초상화, 지도 이미지와 그림은 제외합니다. 위치와 통계로도 경기를 알아볼 수 있으니 공유 전 확인하세요.

실측 장벽 경로를 포함하려면 **관측 기록**에서 경로를 선택한 뒤 일시 정지한 상태로 화면을 미리 보세요. 현재 시점까지 기록된 지점이 2,048개를 넘거나 플레이어, 팀, 공수 필터와 맞지 않으면 해당 경로를 제외합니다. 다른 시점으로 이동하거나 재생을 다시 시작하면 선택이 해제됩니다. 사망 시 적 발견 기록, 마지막 목격 위치와 투사체 경로는 전술 화면에 내보내지 않습니다.

보기 코드는 `#review=1&`로 시작하며 최대 1,800자입니다. 같은 경기를 따로 열고 라운드와 미리보기를 확인한 뒤 **보기 적용**을 누르세요. 코드는 경기를 확인하거나 내려받을 수 없고, 받는 사람의 승패 표시 설정을 바꾸거나 플레이어를 지정할 수 없습니다. 그림은 별도로 동의해야 포함됩니다. 25 cm 단위로 최대 6획, 총 64개 지점까지 담을 수 있습니다. 코드를 가진 누구나 포함된 그림을 읽을 수 있습니다.

## Inspect locations and flights · 목격 위치와 비행 경로 확인

Open **Recorded evidence** and choose an evidence type. A row pauses playback at the recorded time. **Locations and sightings** controls the ringed diamonds on targets and the directional pins for last-seen reports. Choose an alarm to identify its caller and step through targets. A missing target list leaves the location unknown. A pin reports a direction at a specific time. It cannot establish a player's later position.

**Wall and projectile paths** controls both flight types. A hollow square starts a dashed prediction. **Next point** moves along the prediction without advancing the replay. A solid line and moving dot show the observed flight through the playhead. Here **Next point** seeks to the next measured sample. Separate runs never connect. Hiding future winners also hides family coverage, future receipts and later samples.

Watch shows up to five background spatial marks at once. Selecting a row gives its geometry priority. If a dense scene reaches the drawing limit, the panel shows a notice and the accepted records remain available for inspection.

**관측 기록**에서 기록 종류와 행을 선택하면 해당 시각에 재생이 멈춥니다. **관측 위치 및 목격 기록**에서 대상의 위치를 나타내는 원이 든 마름모와 마지막 목격 방향을 나타내는 화살표를 켜고 끌 수 있습니다. 사망 시 적 발견 기록을 선택하면 보고자와 대상을 확인하고 대상별 위치를 살펴볼 수 있습니다. 대상 목록이 없으면 위치도 알 수 없습니다. 화살표는 당시의 방향만 보여 주며 이후의 위치를 뜻하지 않습니다.

**장벽 및 투사체 경로**로 두 비행 경로의 표시를 조절하세요. 빈 네모에서 출발하는 파선은 예측 궤적입니다. **다음 지점**을 눌러도 재생 시각은 수신 시점에 머뭅니다. 실선과 움직이는 점은 현재 시각까지 관측한 비행 경로입니다. 이때 **다음 지점**을 누르면 다음 실측 시각으로 이동합니다. 별개로 기록된 구간은 연결하지 않습니다. 이후 승패를 숨기면 기록 범위, 아직 받지 않은 기록과 이후 표본도 숨깁니다.

관전 모드에서는 배경에 위치와 경로를 한 번에 최대 5개까지 표시합니다. 행을 선택하면 해당 기록을 우선 표시합니다. 지도 표시 한도에 도달하면 안내 문구가 나타나며, 검사에 통과한 기록은 목록에서 계속 확인할 수 있습니다.

## Collect additional observations · 추가 기록 수집

Use a private export, trusted upstream tools and their supported Python environment. Current upstream tools require Python 3.11 or later. The core bridge also supports Python 3.10. The tools directory runs local code. No tools are downloaded.

비공개 내보내기 자료와 신뢰하는 도구를 사용하세요. 도구 폴더의 코드를 실행하므로 출처를 먼저 확인하세요. 현재 도구에는 Python 3.11 이상이 필요하며 기본 변환은 Python 3.10도 지원합니다. 별도로 도구를 내려받지 않습니다.

```sh
vrfview-pack --export "$WORK/export" --tools "$VRFKIT/tools" --review \
  --out "$WORK/evidence.vrfview.json.gz"
```

Check **More → Replay details** for extractor and layer coverage. Solid dots and lines mark measured wall points. Dashed geometry indicates a plan or estimate. The points alone cannot establish width or duration. A receipt can establish that an item changed hands. Recovering your own drop is listed separately. Picking up an orb does not establish a gain amount. Owner and Instigator are recorded roles and can differ.

**설정·정보 → 데이터 정보**에서 도구별 상태와 기록 범위를 확인하세요. 장벽의 점과 실선은 실측 위치이며 파선은 예정 또는 추정 경로입니다. 지점만으로 폭이나 지속 시간을 알 수 없습니다. 무기 전달과 자신이 떨어뜨린 무기의 회수는 따로 셉니다. 구슬 획득만으로 포인트 증가량을 알 수 없습니다. 소유자와 스킬 유발자는 서로 다를 수 있습니다.

When the trusted tools include `extract_effect_phases.py`, **Active effect windows** identifies paired screen flags, the smoke loop and the burrowed state as separate signals. A closed window needs both endpoints on the same actor. An open start remains a tick. Actor removal, fuel use and configured duration cannot establish a stop, visibility, contact or damage.

신뢰하는 도구에 `extract_effect_phases.py`가 있으면 **효과 활성 구간**에 장막 활성 신호 쌍, 연막 효과 반복 재생, 잠복 상태를 구분해 표시합니다. 같은 객체에서 시작과 종료가 모두 확인되어야 구간으로 그립니다. 종료 시점을 모르면 시작점만 표시합니다. 객체 제거, 연료 소모량이나 설정된 지속 시간만으로 종료 시점, 시야, 접촉 또는 피해를 판단할 수 없습니다.

## Extension contract · 확장 형식

Add this top-level member to the [minimal v1 example](BUNDLE_SCHEMA.md#minimal-working-example). The rest of the document stays unchanged.

[기본 v1 예제](BUNDLE_SCHEMA.md#minimal-working-example) 최상위에 아래 객체의 `review` 항목만 추가하세요. 나머지 자료는 그대로 둡니다.

```json
{
  "review": {
    "revision": 1,
    "wallPaths": [{
      "route": "screen",
      "p": 1,
      "pieces": [[[600, 80, 20, 0], [700, 120, 70, 0]]],
      "active": [{ "t": 900, "end": 1800 }]
    }],
    "orbPickups": [{ "t": 1100, "p": 1, "at": [225, 155, 0] }],
    "deathSpots": [{ "t": 1200, "caller": 1, "targets": [{ "at": [115, 96, 20] }] }],
    "lastSeen": [{ "t": 1300, "at": [170, 125, 10], "yaw": 90 }],
    "forecasts": [{ "t": 1450, "object": 1, "path": [
      { "elapsedSeconds": 0, "at": [70, 50, 25] },
      { "elapsedSeconds": 0.18, "at": [230, 240, 40] }
    ] }],
    "projectileRuns": [{ "t": 1500, "object": 2, "samples": [
      [1500, 120, 35, 70], [1600, 150, 78, 75]
    ] }]
  }
}
```

[Field declarations](../src/review/types.ts) and [validators](../src/review/index.ts) define the exact wire format. All families are optional. Use arrays except for the single `matchEnd` object. Omit missing fields. Inside a known row, unknown keys and explicit nulls fail validation. Times are replay milliseconds in nondecreasing order. A window starts at `t` and stops before `end`. An omitted end is unknown. Coordinates are centimetres. Player references are local roster IDs. `r` is a round number. Array links are zero-based and refer to original positions. `event` and `baseEvents` point into core events.

[필드 정의](../src/review/types.ts)와 [검사 코드](../src/review/index.ts)가 형식을 정합니다. 모든 항목은 선택 사항입니다. `matchEnd`만 단일 객체이며 나머지는 배열입니다. 값이 없으면 필드를 생략하세요. 행 내부의 미정의 키와 null은 허용하지 않습니다. 시간은 리플레이 밀리초 단위로 정렬하며 구간은 `t`부터 `end` 직전까지입니다. 끝을 생략하면 종료 시각 미상입니다. 좌표는 cm 단위입니다. 플레이어는 파일 안의 번호, `r`은 라운드 번호입니다. 배열 참조는 0부터 시작하며 `event`와 `baseEvents`는 기본 이벤트를 가리킵니다.

| Family · 항목 | Observation · 근거 |
| --- | --- |
| `wallPaths` | `screen`, `anchor`, `flame` or `tunnel` pieces of `[t,x,y,z]` vertices. Gaps break the line. Optional `active` windows and `baseEvents` links. · 장벽 경로와 활성 구간을 나누고 끊긴 지점은 잇지 않습니다. |
| `gunRequests` | Make, cancel and fulfill calls. Only an exact purchase link identifies a buyer. · 요청, 취소, 처리와 검증된 대리 구매입니다. |
| `weaponDrops`, `weaponPickups`, `transfers` | Optional `drop`, `pickup` and `request` links. Transfers require different holders. · 무기 놓기와 줍기를 연결하며 소유자가 바뀌어야 전달입니다. |
| `ultSteps`, `ultUses`, `orbPickups` | Held and acquired writes, interrupted sequences, server markers including repeats, and reciprocal orb receipts. · 포인트 기록, 끊긴 구간, 반복을 포함한 사용 신호, 구슬 획득입니다. |
| `skillLineage`, `activeEffects` | An observed Owner or a one- or two-link Instigator chain. Windows link a core event and may identify a `signal` of `screen`, `cloud` or `burrowed`. · 소유자와 한두 단계의 유발자 연결을 구분합니다. 활성 구간은 기본 이벤트에 연결하며 장막, 연막 또는 잠복 신호를 기록할 수 있습니다. |
| `transitions`, `votes`, `timeouts`, `timerPauses` | Phase and vote history, timeout intervals and clock pause writes. · 단계 변경, 투표 과정, 타임아웃과 타이머 정지 기록입니다. |
| `matchEnd` | Played totals and outcome basis with separate score awards and an optional vote link. · 진행한 라운드의 점수와 별도로 부여된 점수를 구분합니다. |
| `spikeClocks` | One plant link, sample counts, unreadable values, increases and optional verified terminal. · 설치별 시계 표본, 판독 불가 및 증가 횟수와 검증된 종료입니다. |
| `deathSpots` | Alarm time, optional `caller` and optional `targets` with 1–5 distinct bodies. Each target supplies `at` and optional `p`. · 사망 시각에 보고자와 대상 목록을 선택적으로 기록합니다. 목록이 있으면 1~5개 대상의 위치와 확인된 플레이어 번호를 담습니다. |
| `lastSeen` | Position, optional `p` and `yaw` in [0, 360). Reserved for a verified source. Movement and death alarms cannot supply this family. · 목격 위치, 선택적인 플레이어 번호와 0도 이상 360도 미만의 방향입니다. 전용 기록이 필요하며 이동이나 사망 기록으로 추정하지 않습니다. |
| `forecasts` | Receipt time, positive local `object` and a nonempty `path`. Relative `elapsedSeconds` start at zero and strictly increase. · 수신 시각과 물체 번호, 하나 이상의 예측 지점입니다. 경과 시간은 초 단위이며 0에서 시작해 증가합니다. |
| `projectileRuns` | First observation time, positive local `object` in a separate range and one or more `[t,x,y,z]` samples. Times strictly increase within one round. · 첫 관측 시각과 예측과 겹치지 않는 물체 번호, 하나 이상의 실측 표본입니다. 한 라운드 안에서 시각이 증가합니다. |

The bridge timestamps a release at the verified ownership change. The original holder's inventory slot may clear later. Pickups and transfers use the time the receiving slot confirms the item. A later slot update must still refer to the same binding and actor lifetime within the round. A transfer's optional `pickup` indexes the final `weaponPickups` array, including self-recoveries. The receipt must match time, gun and recipient and link a drop by the sender.

브리지는 무기 소유권이 바뀐 시각을 놓은 시각으로 기록합니다. 원래 소유자의 인벤토리 슬롯은 나중에 비워질 수 있습니다. 줍기와 전달 시각은 받은 사람의 슬롯에서 무기가 확인된 시점입니다. 늦게 도착한 슬롯 기록은 같은 라운드 안에서 같은 슬롯 연결과 액터 수명에 속해야 합니다. 전달 행의 선택 항목인 `pickup`은 본인 무기 회수도 포함한 최종 `weaponPickups` 배열의 인덱스입니다. 시각과 무기, 수령인이 일치하고 전달자가 놓은 무기와 연결되어야 합니다.

Overtime can record two side switches in the same round segment. The earlier write must fall at or before the live start and the later one at or after the post-round start. Both boundaries must be present and distinct. Switches do not assign a team's role.

연장전에서는 한 라운드 구간에 진영 교대가 두 번 기록될 수 있습니다. 첫 기록은 전투 시작 시점까지, 두 번째 기록은 전투 종료 시점부터 인정합니다. 두 경계 시각이 모두 기록되어 있고 서로 달라야 합니다. 교대 기록만으로 팀의 공격·수비 진영을 결정하지 않습니다.

Validate the core first. Ignore unknown review revisions. Quarantine a malformed family as a unit and remove unavailable cross-family links. Coverage conflicts produce a diagnostic. Before secondary indexing, the limits are 65,536 records including nested rows and links, 262,144 spatial samples and 8,192 points per piece. These bounds apply after JSON parsing. They do not limit parsing memory.

기본 자료를 먼저 검사합니다. 모르는 버전은 건너뛰고 형식이 잘못된 기록 종류는 통째로 제외합니다. 사용할 수 없는 연결은 제거하고 집계와 기록 범위가 어긋나면 알려 줍니다. 색인을 만들기 전 한도는 하위 행과 연결을 포함해 65,536행, 공간 표본 262,144개, 연속 경로 하나당 8,192개 지점입니다. 이 한도는 JSON을 읽은 뒤에 적용되므로 파싱 메모리까지 제한할 수는 없습니다.

All 20 families share these limits. Each alarm target and prediction point consumes one nested record and one spatial sample. A last-seen report costs one record and one sample. A measured run costs one record plus one sample per vertex.

20개 기록 종류가 한도를 공유합니다. 발견 대상과 예측 지점은 각각 하위 행 한 개와 공간 표본 한 개로 셉니다. 마지막 목격 기록도 행 한 개와 표본 한 개입니다. 실측 비행은 구간마다 한 행, 꼭짓점마다 표본 한 개로 셉니다.
