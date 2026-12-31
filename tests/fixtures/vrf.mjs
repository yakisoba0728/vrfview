// Synthetic test vectors from vrf-testkit (e96b16d2), generated without a recording.
// Four movement packets share a timestamp. The late roster resolves a single anonymous track.
const movement = [
  '93802a001820180000801d0e6a984efb342bf0df232d04b96e3680df01daeff7c5d3acef9a8ac1fbfd8e62c6322b15db46adc24f2704',
  '24200a0006e448fafb3b05452933000000ed0feec3c1cfb4b4b037067a38b1a9fcdb79165790ff4509bddc37fa5d5641e3b40100c001',
  '24200b10031f469d8e1300c0f8300000ecb16b559568e98bd9f1316d3415',
  '248002a0831d0e6a984efb342bf0df232d04b96e3680df01daeff7c5d3acef9a8ac1fbfd8e62c6322b15db46adc24f27' +
    '9023e9efef1414a5cc000000b43fb80f073fd3d2c2de18e8e1c4a6f26fe7595c41fe1725f472dfe87759058dd3060000' +
    '7f18753a4e0000e3c30000b0c7ae5555a2a52f66c7c7b4d154',
]
const roster = ['13010adc06180a00f084c1e6c157ed1100a06c49e0bfaa3aff993933e44a240b583a339d21f00dafd4102cd1ebccccba84434781741deb2a0b8ff4bb']

const join = (...parts) => Buffer.concat(parts)
const bytes = (...values) => Buffer.from(values)
function words(...values) {
  const b = Buffer.alloc(values.length * 4)
  values.forEach((v, i) => b.writeUInt32LE(v, i * 4))
  return b
}
function floats(...values) {
  const b = Buffer.alloc(values.length * 4)
  values.forEach((v, i) => b.writeFloatLE(v, i * 4))
  return b
}
const pack = n => n < 128 ? bytes(n << 1) : bytes((n << 1) | 1, (n >> 7) << 1)
const blob = data => join(words(data.length), data)
const string = s => blob(Buffer.from(s + '\0'))
const chunk = (kind, ...data) => join(words(kind), blob(join(...data)))
const group = (id, name, slots) => join(pack(id), bytes(2), string(name), pack(slots), bytes(0))
const field = (id, slot, checksum, name) =>
  join(pack(id), bytes(0, 1), pack(slot), words(checksum), bytes(0), string(name), words(0))

const controller = '/Game/Characters/_Core/BaseReplayController.BaseReplayController_C'
const rpc = 'ReplaysClientReceiveRemoteCharacterUpdatesSingleArrayNoAutonomous'
const state = '/Game/GameModes/Bomb/BombPlayerState.BombPlayerState_C'
const motionFields = [
  group(7, controller + '_ClassNetCache', 23), field(7, 0, 1292596038, rpc),
  group(8, '/Script/ShooterGame.ReplayPlayerController:' + rpc, 6),
  field(8, 1, 3517287995, 'RemoteCharacterUpdates'),
  field(8, 2, 1346155746, 'ShooterCharacterNetGuidValue'),
  field(8, 3, 639077222, 'ComponentDataStream'),
]
const rosterFields = [
  group(9, state, 199), field(9, 23, 739601100, 'Subject'), field(9, 198, 1413303948, 'SpawnedCharacter'),
]

function info(stored) {
  return join(words(0x43f4efdd, 7, 1, 0x95a4f03e, 0x7e0b49e4, 0xba43d356, 0x94ff87d9, 7, 60000, 19, 1234),
    string('Synthetic'), words(0, 42, 0, +stored, 0, 0))
}

export function oversizedHeader(size) {
  return join(info(false), words(0, size), Buffer.alloc(size))
}

export function syntheticReplay(stored) {
  const header = chunk(0, words(0x2cf5a13d, 19, 0, 0x11223344, 32, 0x55667788), Buffer.alloc(16),
    bytes(12, 0, 10, 0, 1, 0), words(123456), string('++Ares-Core+release-12.10'), string('18'),
    words(1001, 1002, 1003, 1), string('Ascent'), words(42, 10, 2), string('valorant'), string('competitive'),
    floats(15, 30, 33.3, 250), string('Windows'), bytes(7, 3))
  function data(time, fields, archetype, name, packets) {
    const exports = join(pack(archetype), bytes(1, 0), string(name))
    const frame = join(words(0), floats(time / 1000), pack(fields.length), ...fields, bytes(2), blob(exports),
      Buffer.alloc(18), ...packets.map(hex => join(bytes(0), blob(Buffer.from(hex, 'hex')))), Buffer.alloc(5))
    // A stored Mermaid block exercises the compressed stream path with the same payload.
    const body = stored ? join(words(frame.length, frame.length + 2), bytes(204, 10), frame) : frame
    return chunk(1, words(time, time, body.length, frame.length), body)
  }
  return join(info(stored), header, data(1250, motionFields, 3, controller, movement),
    data(1500, rosterFields, 5, state, roster))
}
