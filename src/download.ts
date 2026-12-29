export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = name
  link.href = url
  try { link.click() }
  finally { setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

export async function downloadDemo(map: 'Foundry' | 'Bind' = 'Foundry') {
  // Always use the generator. Never serialize a match supplied by the user.
  const { demo } = await import('./demo.js')
  const json = new Blob([JSON.stringify(demo(map))], { type: 'application/json' })
  const name = map + '.vrfview.json'
  if (!globalThis.CompressionStream) { download(json, name); return }
  const stream = json.stream().pipeThrough(new CompressionStream('gzip'))
  const compressed = await new Response(stream).blob()
  download(compressed, name + '.gz')
}
