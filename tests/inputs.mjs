import { gzipSync } from 'node:zlib'

export function file(name, rows, separator = '\r\n', compressed = false) {
  const data = rows.map(r => JSON.stringify(r)).join(separator)
  return new File([compressed ? gzipSync(data) : data], name + (compressed ? '.gz' : ''))
}

const columns = (names, other = {}) => names.split(' ').map(name => ({ name, encoding: other[name] ?? 'json_integer' }))
export const registrySchema = columns('net_guid path outer_net_guid', { path: 'json_string' })
export const fieldSchema = columns('time_ms packet_id channel_index actor_net_guid object_net_guid group_path handle field_name ' +
  'compatible_checksum bit_count raw_bits value_i64 value_f64 value_bool value_str', {
  group_path: 'json_string', field_name: 'json_string', raw_bits: 'hex',
  value_f64: 'json_number_finite', value_bool: 'json_boolean', value_str: 'json_string',
})
export const fullRow = r => ({ ...Object.fromEntries(fieldSchema.map(c => [c.name, null])),
  channel_index: 0, packet_id: r.time_ms, bit_count: 0, handle: 0, group_path: '', ...r })

export function table(name, rows, compressed = false, schema = name === 'net_guids' ? registrySchema : undefined) {
  const header = { type: 'schema', format: 'vrfkit.parquet-jsonl', version: 1, rows: rows.length, table: name, columns: schema }
  return file('input.jsonl', [header, ...rows.map(values => ({ type: 'row', values }))], '\n', compressed)
}
export const actor = (actor_net_guid, class_path, time_ms = 0, x = 100, y = 200) =>
  ({ actor_net_guid, time_ms, event: 'open', class_path, spawn_x: x, spawn_y: y, spawn_z: 5 })
export const close = (actor_net_guid, time_ms) => ({ actor_net_guid, time_ms, event: 'close' })
export const move = (character_net_guid, time_ms = 0, pos_x = 0) =>
  ({ character_net_guid, time_ms, pos_x, pos_y: 200, pos_z: 5, yaw: 135, pitch: 0 })
export const field = (time_ms, actor_net_guid, field_name, value, extra) => {
  const decimal = /(?:^|\.)(?:CastTime|LifeResult|NewLife|CurrentRegenPool|DamageDealt|DamageTaken|TimeRemainingToExplode|DefuseProgress)$/
  const key = typeof value === 'string' ? 'value_str' : typeof value === 'boolean' ? 'value_bool' :
    decimal.test(field_name) || typeof value === 'number' && !Number.isInteger(value) ? 'value_f64' : 'value_i64'
  return { time_ms, actor_net_guid, field_name, [key]: value, ...extra }
}
export const rpc = (time, actor, name, payload, packet_id = time) => Object.entries(payload)
  .map(([key, v]) => field(time, actor, name + '.' + key, v, { packet_id }))
export const manifest = (extra = {}) => new File([JSON.stringify({
  duration_ms: 9000, players: [{ actor_net_guid: 1, character_net_guid: 10, subject: 'local-test' },
    { actor_net_guid: 2, character_net_guid: 20 }], ...extra,
})], 'manifest.json')

export const ndjson = (name, rows) => file(name + '.ndjson', rows, '\n')
export const spawn = (actor_net_guid, replication_class_path, time_ms = 0) =>
  ({ type: 'actor_spawned', time_ms, actor_net_guid, replication_class_path })
export const property = (time_ms, actor_net_guid, payload) => ({ type: 'export_group_received', time_ms, actor_net_guid, payload })
export const call = (time_ms, actor_net_guid, function_name, payload = {}) => ({ type: 'rpc_received', time_ms, actor_net_guid, function_name, payload })
export const valMove = (shooter_character_net_guid, time_ms = 0, position = { x: 0, y: 200, z: 5 }, yaw = 135) =>
  ({ time_ms, shooter_character_net_guid, position, yaw, pitch: 0 })
