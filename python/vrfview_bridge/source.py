"""Bounded Arrow readers and the allow-list for anonymous provenance."""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from .lifetimes import ActorClasses


def _unique_fields(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate local class catalog field")
    return obj


CLASSES = json.loads(Path(__file__).with_name("classes.json").read_bytes(), object_pairs_hook=_unique_fields)
WALL_RPCS = CLASSES["wallRpcs"]
BOMB_FIELDS = set(CLASSES["bombFields"])
DISSIPATION = "|".join(re.escape(name) for name in CLASSES["dissipation"])
WALL_FIELDS = "|".join(
    re.escape(f"{name}.{key}") for name, (_, fields, *_) in WALL_RPCS.items() for key in fields
)
PROJECTILE_PATH = "MulticastSetPath.NetworkedProjectilePath"
INDICATOR_LOCATION = "MulticastTriggerExplodeIndicator.IndicatorLocation"
MOVEMENT = ("time_ms", "pos_x", "pos_y", "pos_z", "yaw", "pitch", "character_net_guid")
COLUMNS = (
    "time_ms",
    "packet_id",
    "channel_index",
    "handle",
    "actor_net_guid",
    "object_net_guid",
    "group_path",
    "field_name",
    "value_i64",
    "value_f64",
    "value_bool",
    "value_str",
    "compatible_checksum",
    "bit_count",
    "raw_bits",
)
# Match dictionary entries before expanding the selected rows.
FIELDS = (
    r"241|Money|SpawnedCharacter|NumUltimatePoints|AggregateAssists|CurrentEquippable|NewCurrentEquippable|"
    r"ItemSlots|Contents|bUltimateActive|MulticastSetPhase\.NewPhase|RoundResults\[\d+\]\."
    r"(WinningTeam|WinningTeamRole|RoundResult|RoundNumber)|"
    r"Owner|Instigator|CurrentDefuser|CurrentDefuseSection|TimeRemainingToExplode|DefuseProgress|PlantedAtSite|"
    r"Bomb(PlantedRPC(\.(BombPlanter|PlantSite|PlantLocation))?|PlantStartRPC\.Planter|"
    r"PlantCancelRPC(\.PlantSite)?|DefusedRPC\.DefusingCharacter)|"
    r"MulticastNotifyDamage_(Point|Base)\..+|Multicast(SectionLifeChange|NotifyHeal|NotifyOverhealDecay)\."
    r"LifeChange(Events|BySection)\[\d+\]\.(ChangedComponent|LifeResult)|"
    r"MulticastEndDownedTimer|MulticastRecoverWhileDowned\.RecoveredByPlayer|"
    rf"{re.escape(PROJECTILE_PATH)}|{re.escape(INDICATOR_LOCATION)}|"
    rf"{WALL_FIELDS}|IsAlive_0|WallActivated|RuntimeRadius|{DISSIPATION}"
)
DIRECT = {
    "lives": (
        r"MulticastReceivePlayerResurrectEvent\.(ResurrectedPlayer|ResurrectorPlayer)|"
        r"MulticastReceivePlayerTemporaryDeathEvent(_Point|_Base)?\.(DownedPlayer|bRecoversInstantly)|"
        r"MulticastResetForRespawn\.(ShooterCharacter|249|Translation|Scale3D)"
    ),
    "engagements": r"AggregateKills",
    "ability_resources": (
        r"PlayerState|AbilityCastsThisRound(\[\d+\]\.(Player|Round|RoundPhase|Slot|CastTime|CastLocation)(_.+)?)?"
    ),
    "firing": r"ReplayPlayContinuousEffectAtLocation\.(248|ObjectValues|VectorValues|FloatValues)",
    "firearms": r"CurrentState|AuthResourceAmount",
    "actor_tracks": r"ReplicatedMovement",
    "armor": r"CurrentRegenPool|MulticastNotifySetLife\.(NewLife|bNewAlive)",
    "spike_interactions": r"BombDefuseState|BombDefuse(StartRPC(\.Defuser)?|StopRPC|CheckpointReachedRPC\..+)",
}

# No source filenames, account or match identifiers, opaque fields or user-authored strings.
PUBLIC_LEVELS = {"/game/maps/" + level.lower(): "/Game/Maps/" + level for level in CLASSES["mapLevels"]}
PUBLIC_FLAGS = ("is_live", "compressed", "encrypted")
PUBLIC_NUMBERS = (
    "source_size_bytes",
    "duration_ms",
    "replay_changelist",
    "elapsed_ms",
    "info_network_version",
    "header_network_version",
    "engine_network_protocol_version",
    "network_checksum",
    "game_network_protocol_version",
    "custom_version_count",
    "info_custom_version_count",
    "ue4_version",
    "ue5_version",
    "flags",
    "header_trailing_bytes",
    "min_record_hz",
    "max_record_hz",
    "frame_limit_in_ms",
    "checkpoint_limit_in_ms",
    "dropped_field_exports",
    "replaced_export_groups",
    "renamed_field_exports",
)


MAX_SAFE = 2**53 - 1


class ExportError(ValueError):
    """Fixed diagnostics safe to display without exposing source values."""


def finite(value) -> bool:
    # Also bounds coordinates, integer conversions and JSON shared with JS.
    return type(value) in (int, float) and -MAX_SAFE <= value <= MAX_SAFE


def timestamp(value) -> bool:
    return type(value) is int and 0 <= value <= MAX_SAFE


def version_text(value):
    return (
        value if isinstance(value, str) and re.fullmatch(r"[0-9]{1,6}(?:\.[0-9]{1,6}){1,3}", value) else None
    )


def counters(data: dict, keys) -> dict:
    return {k: data[k] for k in keys if timestamp(data.get(k))} if isinstance(data, dict) else {}


def _metrics(data: dict, group: str) -> dict:
    result = counters(data, CLASSES["metrics"][group])
    if group == "quality" and type(data.get("checkpoints_enabled")) is bool:
        result["checkpoints_enabled"] = data["checkpoints_enabled"]
    for key in CLASSES["metricChildren"].get(group, ()):
        if isinstance(data.get(key), dict):
            result[key] = _metrics(data[key], key)
    return result


def public(data: dict, diag=None) -> tuple[dict, dict]:
    safe = counters(data, PUBLIC_NUMBERS)
    safe.update({k: data[k] for k in PUBLIC_FLAGS if type(data.get(k)) is bool})
    for key in ("quality", "counts", "stats"):
        if isinstance(data.get(key), dict):
            safe[key] = _metrics(data[key], key)
    for key in ("replay_version", "vrfkit_version"):
        value = data.get(key)
        if version_text(value):
            safe[key] = value
    build = data.get("replay_build")
    if isinstance(build, str) and re.fullmatch(
        r"(?:\+\+Ares-Core\+release-(?:china-)?)?[0-9]{1,3}\.[0-9]{1,3}", build
    ):
        safe["replay_build"] = build
    levels = data.get("level_names_and_times")
    roots = set()
    for item in levels if isinstance(levels, list) else ():
        url = item.get("name") if isinstance(item, dict) else None
        if (
            isinstance(url, str)
            and re.fullmatch(
                r"/Game/Maps/(?:[A-Za-z0-9_]{1,48}/){0,4}[A-Za-z0-9_]{1,48}", url, re.IGNORECASE | re.ASCII
            )
            and not re.search(
                r"/(?:(?:main)?menu(?:map)?|frontend|lobby|loading)(?:/|$)|[a-f0-9]{32}", url, re.IGNORECASE
            )
        ):
            roots.add(url.lower())
    if len(roots) == 1 and (url := PUBLIC_LEVELS.get(next(iter(roots)))):
        return safe, {"name": url.rsplit("/", 1)[-1], "url": url}
    if len(roots) > 1 and diag is not None:
        diag["multipleMaps"] = len(roots)
    return safe, {"name": "Unknown map"}


def rows(path: Path, columns: tuple, *, pattern: str | None = None, ordinals=False):
    if not path.is_file():
        return
    with pq.ParquetFile(path, pre_buffer=False) as source:
        names = [c for c in columns if c in source.schema_arrow.names]
        offset = 0
        for batch in source.iter_batches(columns=names, use_threads=False, batch_size=32768):
            length = len(batch)
            if pattern:
                col = batch.column("field_name")
                if pa.types.is_dictionary(col.type):
                    mask = pc.take(pc.match_substring_regex(col.dictionary, pattern), col.indices)
                else:
                    mask = pc.match_substring_regex(col, pattern)
                batch = batch.filter(mask)
            if ordinals:
                indices = pc.indices_nonzero(mask).to_pylist() if pattern else range(length)
                for i, row in zip(indices, batch.to_pylist(), strict=True):
                    row["physical_row_ordinal"] = offset + i
                    yield row
            else:
                yield from batch.to_pylist()
            offset += length


class Export:
    def __init__(self, root: Path):
        self.root = root
        self.manifest = json.loads((root / "manifest.json").read_bytes())
        if not isinstance(self.manifest, dict):
            raise TypeError("Export manifest must be an object")
        self.diag = Counter(nonFinite=0, parked=0, unknownPawn=0, duplicateTimes=0)
        self.tables = {}
        for table in ("actors", "fields", "net_guids", "events", "movement"):
            file = root / f"{table}.parquet"
            if file.exists():
                with pq.ParquetFile(file) as source:
                    self.tables[table] = source.metadata.num_rows
        if not self.tables.get("movement"):
            raise ExportError("Export requires non-empty movement.parquet")
        self.actors = list(
            self._clocked(
                rows(
                    root / "actors.parquet",
                    (
                        "time_ms",
                        "packet_id",
                        "channel_index",
                        "actor_net_guid",
                        "event",
                        "class_path",
                        "spawn_x",
                        "spawn_y",
                        "spawn_z",
                        "spawn_yaw",
                    ),
                ),
                "time_ms",
            )
        )
        self.registry = {
            r["net_guid"]: (r.get("path"), r.get("outer_net_guid"))
            for r in rows(root / "net_guids.parquet", ("net_guid", "path", "outer_net_guid"))
        }
        self.classes = ActorClasses(self.actors)
        self.timeline = sorted(
            self._clocked(
                rows(
                    root / "events.parquet",
                    (
                        "group",
                        "time1",
                        "time2",
                        "word0",
                        "word1",
                        "payload_tag",
                        "payload_name",
                        "payload_seconds",
                    ),
                ),
                "time1",
            ),
            key=lambda r: r["time1"],
        )

    def _clocked(self, records, key):
        for row in records:
            if timestamp(row.get(key)):
                yield row
            else:
                self.diag["invalidTime"] += 1

    def spawns(self, checksum):
        selected = ("time_ms", "actor_net_guid", "field_name", "value_i64", "compatible_checksum")
        records = rows(self.root / "fields.parquet", selected, pattern=r"^SpawnedCharacter$")
        for row in self._clocked(records, "time_ms"):
            if row.get("compatible_checksum") not in (None, checksum):
                self.diag["unverifiedFieldLayout"] += 1
                continue
            yield row["actor_net_guid"], row.get("value_i64")

    def fields(self, views=()):
        selected = [FIELDS, *(expr for key, expr in DIRECT.items() if key not in views)]
        source = rows(
            self.root / "fields.parquet", COLUMNS, pattern="^(" + "|".join(selected) + ")$", ordinals=True
        )
        for row in self._clocked(source, "time_ms"):
            value = next(
                (
                    row.get(k)
                    for k in ("value_i64", "value_f64", "value_bool", "value_str")
                    if row.get(k) is not None
                ),
                None,
            )
            if type(value) in (float, int) and not finite(value):
                self.diag["nonFinite"] += 1
                if row["field_name"] not in BOMB_FIELDS:
                    continue
                value = None
            yield row, value

    def tracks(
        self, pawns: dict[int, int], hz: int, *, boundaries=(), summons=None, resets=None
    ) -> list[dict]:
        """Keep observed samples, including both sides of resets and body changes."""
        pieces = defaultdict(list)
        # Negative keys keep non-player tracks out of the roster and its bounds.
        owners_by_body = {guid: -guid for guid in (summons or {}) if guid > 0}
        owners_by_body.update(pawns)
        with pq.ParquetFile(self.root / "movement.parquet", pre_buffer=False) as source:
            if not set(MOVEMENT) <= set(source.schema_arrow.names):
                raise ExportError("Export movement schema needs time, character, position and rotation")
            columns = list(MOVEMENT)
            if resets and "packet_id" in source.schema_arrow.names:
                columns.append("packet_id")
            for batch in source.iter_batches(columns=columns, use_threads=False):
                cols = [batch.column(c).to_numpy(zero_copy_only=False) for c in MOVEMENT]
                t, x, _, z, _, _, guid = cols
                bad = np.zeros(len(t), dtype=bool)
                for column in cols:
                    invalid = ~np.isfinite(column)
                    self.diag["nonFinite"] += int(invalid.sum())
                    bad |= invalid
                    bad |= (column < -MAX_SAFE) | (column > MAX_SAFE)
                bad |= (t < 0) | (t != np.floor(t)) | (guid != np.floor(guid))
                # vrfkit's park slot. A low Z alone can also indicate a real fall.
                parked = (np.abs(x + 50000) <= 2000) & (np.abs(z + 49900) <= 2000)
                self.diag["parked"] += int(parked.sum())
                valid = ~(bad | parked)
                # A rejected first observation still disqualifies a pending reset pose.
                include = valid | (
                    bool(resets)
                    & (t >= 0)
                    & (t <= MAX_SAFE)
                    & (t == np.floor(t))
                    & (guid > 0)
                    & (guid <= MAX_SAFE)
                    & (guid == np.floor(guid))
                )
                bodies, inverse = np.unique(guid[include], return_inverse=True)
                owners = np.array([owners_by_body.get(int(body), 0) for body in bodies], dtype=np.int64)[
                    inverse
                ]
                self.diag["unknownPawn"] += int(((owners == 0) & valid[include]).sum())
                if resets:
                    cols.append(
                        batch.column("packet_id").to_numpy(zero_copy_only=False)
                        if "packet_id" in columns
                        else np.full(len(t), -1)
                    )
                data = np.column_stack([c[include] for c in cols]).astype(np.float64, copy=False)
                data[~valid[include], 1] = np.nan
                for player in np.unique(owners):
                    if player:
                        pieces[int(player)].append(data[owners == player])
        tracks = []
        for player, segments in sorted(pieces.items()):
            frames = np.concatenate(segments)
            if (np.diff(frames[:, 0]) < 0).any():
                frames = frames[np.argsort(frames[:, 0], kind="stable")]
            poses = (resets or {}).get(player)
            if poses:
                frames = insert_resets(frames, poses, self.classes, self.diag)
            frames = frames[np.isfinite(frames[:, 1])]
            if not len(frames):
                continue
            unique = np.r_[np.diff(frames[:, 0]) != 0, True]
            self.diag["duplicateTimes"] += int((~unique).sum())
            frames = frames[unique]
            changes = frames[1:, 6] != frames[:-1, 6]
            times = {r["time_ms"] for r in poses or ()}
            if times:
                changes |= np.isin(frames[1:, 0], list(times))
            cuts = frames[1:, 0][changes].astype("int64").tolist()
            if hz:
                frames = sample_frames(frames, hz, boundaries, changes)
            if player < 0:
                summons[-player] = frames[:, :4].tolist()
                continue
            samples = frames[:, :6].ravel().tolist()
            samples[::6] = frames[:, 0].astype("int64").tolist()
            tracks.append({"p": player, "samples": samples})
            if cuts:
                tracks[-1]["cuts"] = cuts
            if gaps := sorted(t for t in times.difference(cuts) if t > samples[0]):
                tracks[-1]["gaps"] = gaps
        if not tracks:
            raise ExportError("Export has no finite movement for known player bodies")
        return tracks


def insert_resets(frames, poses, classes, diag):
    """Require the first following observation in the same life, as in vrfkit's life report."""
    clock, extra = frames[:, 0], []
    poses.sort(key=lambda r: (r["time_ms"], r.get("packet") or 0))
    for index, row in enumerate(poses):
        t, body, packet = row["time_ms"], row["body"], row.get("packet")
        i = np.searchsorted(clock, t)
        while i < len(clock) and clock[i] == t:
            if packet is None or not frames[i, 7] >= 0:
                diag["unorderedResetSamples"] += 1
            elif frames[i, 7] >= packet:
                break
            frames[i, 1] = np.nan
            i += 1
        if i == len(clock) or not t < clock[i] <= t + 480 or not row.get("at"):
            continue
        if index + 1 < len(poses) and poses[index + 1]["time_ms"] <= clock[i]:
            continue
        life = classes.current(body, t, packet)
        p = frames[i, 7]
        if (
            life
            and frames[i, 6] == body
            and np.isfinite(frames[i, 1])
            and life.contains(clock[i], int(p) if np.isfinite(p) and p >= 0 else None)
        ):
            extra.append([t, *row["at"], row["yaw"], 0, body, -1])
            row["projected"] = True
    if not extra:
        return frames
    return np.insert(frames, np.searchsorted(clock, np.asarray(extra)[:, 0]), extra, axis=0)


def sample_frames(frames, hz, boundaries, changes):
    """Keep both sides of observed discontinuities, including within one Hz bin."""
    clock = frames[:, 0]
    keep = np.r_[True, np.diff(clock * hz // 1000) != 0]
    keep[-1] = True
    gaps = np.diff(clock) > 1000
    jumps = sum(np.square(np.diff(frames[:, i])) for i in (1, 2, 3)) >= 500**2
    edges = np.flatnonzero(changes | gaps | jumps)
    keep[edges] = keep[edges + 1] = True
    indices = np.searchsorted(clock, boundaries)
    indices = indices[(indices > 0) & (indices < len(clock))]
    keep[indices - 1] = keep[indices] = True
    return frames[keep]
