"""Stage and verify the redacted native v1 projection without re-encoding it."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import zlib
from pathlib import Path

from .observations import AGENT_CODES, PUBLIC_WEAPONS
from .source import PUBLIC_LEVELS, ExportError, finite, timestamp, version_text

MAX_ENCODED = 256 * 1024 * 1024
MAX_DECODED = 256 * 1024 * 1024
_CHUNK = 128 * 1024

# Native output is a closed vocabulary. Reject arbitrary strings (including
# escaped paths and identifiers) even when a producer claims redaction.
_AGENTS = set(AGENT_CODES) | {"Aggrobot", None}
_WEAPONS = PUBLIC_WEAPONS | {"Defuser", None}
_TEAMS = {"Red", "Blue"}
_ARMOR = {"Light", "Heavy", "Plasma", None}
_NOTES = {
    "Main stream only. Player labels and numbers are local to this recording.",
    "States reflect transmitted changes. A missing observation does not imply a zero balance.",
    "Ability times are estimates where the reported phase and buy end share an origin.",
}


def _names(names):
    return frozenset(names.split())


_EVENTS = _names(
    "kill damage revive shot plant planting defuse defusing explode carry drop switch progress fuse "
    "ability ultimate blind"
)
_RESULTS = _names("elimination defuse detonation time_expired cheat surrendered round_outcome_count invalid")
_STATES = _names(
    "hp overheal armor armorType regenPool credits weapon equippedSlot magazineAmmo reserveAmmo "
    "reloading ult assists"
)
_LAYERS = (
    _EVENTS
    | _STATES
    | _names(
        "players rounds teams movement respawnPoses loadouts identifiedDeaths temporary summon mapCursor "
        "mapClicks actorMotion smoke ground wall trap patch cells"
    )
)
_DIAGNOSTICS = _names(
    "actor_closed ambiguous_actor_lifecycle ambiguous_player_state event_time_lifecycle_boundary "
    "event_time_mapping_boundary lifecycle_time_regression no_prior_actor_open no_prior_player_state "
    "non_character_actor null_player_state null_reference untyped_player_state "
    "ambiguousCastClock ambiguousKillDamage ambiguousPawns conflictingTeam damageWithoutPlayer duplicateTimes "
    "estimatedCastTime invalidAction invalidCastOffset invalidDefuseSection invalidFirearm invalidFuse "
    "invalidInventory invalidPhaseOrder invalidPose invalidProgress invalidReset invalidShield invalidTimer "
    "missingBlindUpdates missingCastClock missingCastTransition missingLocationPlays missingRoundPhases "
    "openBlind parked parkedReset previousLifeSamples projectiles refusedLocationPlay resetCorrections resetGaps "
    "resetWithoutTrack ultimateMarkers unassignedBlind unknownAgent unknownBlindClass unknownPawn unknownReset "
    "unknownRevive unknownReviver unlabelledArmor unlabelledItem unmatchedKillDamage unmeasuredLocationProfile "
    "unorderedResetSamples unplacedArmorLife unplacedCast unplayedAwards unresolvedCarrier unresolvedDeathKiller "
    "unresolvedDeathRoster unresolvedDeathVictim unresolvedShooter unresolvedVictim unsegmented"
)


def _check(condition):
    if not condition:
        raise ExportError("invalid or non-redacted native v1 output")


def _object(pairs):
    obj = dict(pairs)
    _check(len(obj) == len(pairs))
    return obj


def _document(stage, compressed):
    if not compressed:
        with stage.open("rb") as stream:
            data = stream.read(MAX_DECODED + 1)
        _check(len(data) <= MAX_DECODED)
    else:
        # gzip.open transparently concatenates members and accepts zero padding.
        # Require a single stream with CRC/length checked and no optional fields.
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
        data = bytearray()
        with stage.open("rb") as stream:
            _check(stream.read(4) == b"\x1f\x8b\x08\x00")
            stream.seek(0)
            while chunk := stream.read(_CHUNK):
                _check(not decoder.eof)
                data.extend(decoder.decompress(chunk, MAX_DECODED - len(data) + 1))
                _check(len(data) <= MAX_DECODED and not decoder.unused_data)
        _check(decoder.eof)
    return json.loads(data.decode("utf-8"), object_pairs_hook=_object)


def _provenance(p, hz):
    _check(
        p.keys()
        <= {
            "source",
            "projection",
            "redacted",
            "build",
            "vrfkitVersion",
            "sampleHz",
            "notes",
            "counts",
            "tables",
            "diagnostics",
            "layers",
            "manifest",
        }
    )
    _check(p["source"] == "vrfkit" and p["projection"] == "native" and p["redacted"] is True)
    _check(type(p["sampleHz"]) is int and p["sampleHz"] == hz)
    _check(p["vrfkitVersion"] is None or version_text(p["vrfkitVersion"]))
    _check(
        p["build"] is None
        or re.fullmatch(r"(?:\+\+Ares-Core\+release-(?:china-)?)?[0-9]{1,3}\.[0-9]{1,3}", p["build"])
    )
    _check(isinstance(p["notes"], list) and all(note in _NOTES for note in p["notes"]))
    _check(p["layers"].keys() <= _LAYERS)
    _check(all(value in ("partial", "present", "empty", "unavailable") for value in p["layers"].values()))
    for values, keys in (
        (p["counts"], _LAYERS),
        (p["diagnostics"], _DIAGNOSTICS),
        (p.get("tables", {}), {"actors", "events", "fields", "movement"}),
        (p["manifest"], {"duration_ms", "packets", "frames", "replay_data_chunks", "decode_errors"}),
    ):
        _check(values.keys() <= keys and all(timestamp(n) for n in values.values()))
    return p["counts"]


def _rounds(rounds, players):
    end = 0
    for number, row in enumerate(rounds, 1):
        _check(
            row.keys()
            <= {
                "number",
                "sourceNumber",
                "start",
                "end",
                "live",
                "post",
                "attack",
                "winner",
                "result",
                "scoreAward",
                "hasPlayedResult",
                "loadouts",
            }
        )
        _check(timestamp(row["number"]) and row["number"] == number and timestamp(row.get("sourceNumber", 0)))
        for key in ("start", "live", "post", "end"):
            value = row.get(key, end)
            _check(timestamp(value) and value >= end)
            end = value
        _check(row["end"] > row["start"])
        _check(all(row[k] in _TEAMS for k in ("attack", "winner") if k in row))
        _check("result" not in row or row["result"] in _RESULTS)
        _check(all(type(row[k]) is bool for k in ("scoreAward", "hasPlayedResult") if k in row))
        _check(not (row.get("scoreAward") and row.get("hasPlayedResult")))
        seen = set()
        if "loadouts" in row:
            _check("live" in row and isinstance(row["loadouts"], list))
        for item in row.get("loadouts", ()):
            _check(item.keys() == {"p", "primary", "sidearm", "armorType"})
            _check(timestamp(item["p"]) and item["p"] in players and item["p"] not in seen)
            seen.add(item["p"])
            _check(
                item["primary"] in _WEAPONS and item["sidearm"] in _WEAPONS and item["armorType"] in _ARMOR
            )


def _movement(tracks, players):
    seen = set()
    total = 0
    for track in tracks:
        _check(track.keys() <= {"p", "samples", "cuts", "gaps"})
        p, samples = track["p"], track["samples"]
        _check(timestamp(p) and p in players and p not in seen)
        seen.add(p)
        _check(isinstance(samples, list) and samples and len(samples) % 6 == 0)
        total += len(samples) // 6
        _check(all(finite(v) for v in samples))
        for index in range(0, len(samples), 6):
            _check(timestamp(samples[index]) and (not index or samples[index] > samples[index - 6]))
        for key in ("cuts", "gaps"):
            if key not in track:
                continue
            _check(isinstance(track[key], list))
            last, offset = samples[0], 6
            for t in track[key]:
                _check(timestamp(t) and t > last)
                if key == "cuts":
                    while offset < len(samples) and samples[offset] < t:
                        offset += 6
                    _check(offset < len(samples) and samples[offset] == t)
                last = t
    return total


def _point(value):
    return isinstance(value, list) and len(value) == 3 and all(finite(v) for v in value)


def _timeline(rows, players, events):
    previous = kills = 0
    allowed = {"t", "p"} | (_EVENT_FIELDS if events else _STATES)
    for row in rows:
        _check(row.keys() <= allowed and timestamp(row["t"]) and row["t"] >= previous)
        previous = row["t"]
        _check(events or "p" in row)
        for key in ("p", "target", "caster", "credit"):
            if key in row:
                _check(timestamp(row[key]) and row[key] in players)
        _check(row.get("weapon") in _WEAPONS and row.get("armorType") in _ARMOR)
        _check(not events or "weapon" not in row or row["weapon"] is not None)
        if events:
            kind = row["kind"]
            _check(kind in _EVENTS and row.get("effectAgent") in _AGENTS)
            _check("effectAgent" not in row or row["effectAgent"] is not None)
            kills += kind == "kill"
            _check("caster" not in row or kind == "revive")
            _check("credit" not in row or kind == "damage")
            _check("end" not in row or timestamp(row["end"]) and row["end"] >= previous)
            _check(all(_point(row[k]) for k in ("at", "vector") if k in row))
            if "extraVectors" in row:
                extra = row["extraVectors"]
                _check(kind == "shot" and "vector" in row and isinstance(extra, list) and len(extra) <= 14)
                _check(all(_point(point) for point in extra))
            _check("projectileCount" not in row or kind == "shot" and timestamp(row["projectileCount"]))
            _check("site" not in row or row["site"] in ("A", "B", "C"))
            if "section" in row:
                section = row["section"]
                _check(section is None or timestamp(section))
                _check(
                    kind == "progress" and section in (None, 0, 1, 2) or kind == "defusing" and section == 1
                )
            if "hitRegion" in row or "zoomed" in row:
                _check(kind in ("damage", "kill"))
                if "hitRegion" in row:
                    _check(row["hitRegion"] in ("normal", "head", "legs"))
                    _check("head" not in row or row["head"] == (row["hitRegion"] == "head"))
        else:
            _check("equippedSlot" not in row or row["equippedSlot"] in (3, 4, 5, 9))
            for key in ("magazineAmmo", "reserveAmmo"):
                _check(row.get(key) is None or timestamp(row[key]))
        for key in ("active", "head", "zoomed", "wallbang", "lethal", "reloading"):
            _check(key not in row or type(row[key]) is bool or key == "reloading" and row[key] is None)
        for key in _NUMERIC & row.keys():
            _check(finite(row[key]) or row[key] is None and key in {"armor", "regenPool"})
    return kills


_NUMERIC = {
    "ammo",
    "burst",
    "amount",
    "taken",
    "slot",
    "seconds",
    "hp",
    "overheal",
    "armor",
    "regenPool",
    "credits",
    "ult",
    "assists",
}
_EVENT_FIELDS = _names(
    "kind target caster credit effectAgent end at vector extraVectors projectileCount ammo burst weapon "
    "amount taken hitRegion zoomed lethal head wallbang slot site seconds section active"
)


def _validate(doc, hz):
    _check(
        doc.keys()
        == {"format", "version", "map", "players", "rounds", "tracks", "states", "events", "provenance"}
    )
    _check(doc["format"] == "vrfview" and type(doc["version"]) is int and doc["version"] == 1)
    counts = _provenance(doc["provenance"], hz)
    level = doc["map"]
    _check(
        level == {"name": "Unknown map"}
        or (
            level.keys() == {"name", "url"}
            and level["url"] in PUBLIC_LEVELS.values()
            and level["name"] == level["url"].rsplit("/", 1)[1]
        )
    )
    for key in ("players", "rounds", "tracks", "states", "events"):
        _check(isinstance(doc[key], list) and (doc[key] or key in ("states", "events")))
    players = set()
    for player in doc["players"]:
        _check(player.keys() == {"id", "label", "agent", "team"})
        p = player["id"]
        _check(timestamp(p) and p == len(players) + 1 and player["label"] == f"Player {p}")
        _check(player["agent"] in _AGENTS and (player["team"] is None or player["team"] in _TEAMS))
        players.add(p)
    _rounds(doc["rounds"], players)
    _check(counts["movement"] == _movement(doc["tracks"], players))
    _timeline(doc["states"], players, False)
    _check(counts["kill"] == _timeline(doc["events"], players, True))
    for key in ("rounds", "players"):
        _check(counts.get(key, len(doc[key])) == len(doc[key]))
    return len(players), len(doc["rounds"]), counts["movement"], counts["kill"]


def _capture(command, stage):
    # Bound disk use even if a child writes indefinitely. Reap on interruption.
    with (
        stage.open("xb") as sink,
        subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
        ) as child,
    ):
        try:
            while chunk := child.stdout.read(_CHUNK):
                if sink.tell() + len(chunk) > MAX_ENCODED:
                    raise ExportError("native bundle exceeds the encoded size limit")
                sink.write(chunk)
            if child.wait():
                raise ExportError(
                    "vrfkit vrfview failed. Check native command support and replay compatibility"
                )
        except BaseException:
            child.kill()
            raise


def _destination(dest, inputs):
    if dest.is_symlink() or dest.exists() and not dest.is_file():
        raise ExportError("choose a regular native output file")
    name = str(dest.resolve()).casefold()
    if any(
        name == str(path.resolve()).casefold() or dest.exists() and dest.samefile(path) for path in inputs
    ):
        raise ExportError("native output conflicts with an input")


def _binding(backend):
    if backend == "cli":
        return None
    if backend not in ("auto", "py"):
        raise ExportError("unknown native backend")
    try:
        from vrfkit import to_vrfview_bytes
    except (ImportError, OSError):
        to_vrfview_bytes = None
    if callable(to_vrfview_bytes):
        return to_vrfview_bytes
    if backend == "py":
        raise ExportError("vrfkit Python binding unavailable. Install vrfkit-py or use --backend cli")
    return None


def _project(binding, replay, stage, hz, compressed):
    # Never retry a decode or a rejected document under a different producer.
    try:
        data = binding(replay.resolve(), sample_hz=hz, gzip=compressed)
    except Exception:  # noqa: BLE001 - binding errors can carry private input details.
        raise ExportError("vrfkit Python projection failed") from None
    _check(type(data) is bytes and len(data) <= MAX_ENCODED)
    with stage.open("xb") as sink:
        sink.write(data)


def pack_native(replay: Path, dest: Path, executable: str, hz: int, *, backend="cli"):
    if type(hz) is not int or not 0 <= hz <= 1000:
        raise ExportError("native sample rate must be between 0 and 1000")
    binding = _binding(backend)
    binary = shutil.which(executable)
    if binding is None and not binary:
        raise ExportError("vrfkit unavailable. Set --vrfkit-bin or check PATH")
    if not replay.is_file():
        raise ExportError("choose a readable replay")
    inputs = (replay, Path(binary)) if binary else (replay,)
    _destination(dest, inputs)
    dest.parent.mkdir(parents=True, exist_ok=True)
    compressed = dest.suffix.casefold() == ".gz"
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".vrfview-") as work:
        stage = Path(work) / "bundle"
        if binding is None:
            # Pin the program selected during preflight, even with a relative PATH entry.
            command = [os.path.abspath(binary), "vrfview", "--sample-hz", str(hz)]
            if compressed:
                command.append("--gzip")
            command.extend(["--", str(replay.resolve())])
            _capture(command, stage)
        else:
            _project(binding, replay, stage, hz, compressed)
        try:
            summary = _validate(_document(stage, compressed), hz)
        except (
            ValueError,
            TypeError,
            LookupError,
            AttributeError,
            RecursionError,
            OverflowError,
            zlib.error,
        ):
            raise ExportError("invalid or non-redacted native v1 output") from None
        size = stage.stat().st_size
        stage.chmod(0o600)
        _destination(dest, inputs)
        os.replace(stage, dest)
        return (*summary, size)
