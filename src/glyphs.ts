/** Original line symbols on a 24-unit grid, shared by controls and player badges. */
export const glyphs = {
  pan: 'M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3',
  pen: 'M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4M5 15l4 4',
  arrow: 'M5 19L19 5M7 5h12v12',
  circle: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 12l6-6',
  ruler: 'M2 15L15 2l7 7L9 22zM6 11l3 3M10 7l2 2M14 3l3 3',
  undo: 'M9 5L3 11l6 6M3 11h11q7 0 7 7',
  clear: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  heat: 'M12 2c2 5-5 7-2 12 2-1 4-3 5-6 5 4 6 14-3 14C1 22 3 10 12 2z',
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
  reset: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5M9 12h6M12 9v6',
  follow: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 2v6M12 16v6M2 12h6M16 12h6',
  play: 'M7 4l13 8-13 8z', pause: 'M7 5h3v14H7zM15 5h3v14h-3z',
  prev: 'M6 5v14M18 5L8 12l10 7z', next: 'M18 5v14M6 5l10 7-10 7z',
  back: 'M4 11a8 8 0 1 1 2 7M4 11V4M4 11h7',
  forward: 'M20 11a8 8 0 1 0-2 7M20 11V4M20 11h-7',
  repeat: 'M3 11V8q0-3 3-3h13m-3-3 3 3-3 3M21 13v3q0 3-3 3H5m3 3-3-3 3-3',
  open: 'M3 20V5h7l3 3h7v3M3 20l3-9h16l-3 9z',
  layers: 'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
  map: 'M3 5l6-3 6 3 6-3v17l-6 3-6-3-6 3zM9 2v17M15 5v17',
  list: 'M3 5h1M3 12h1M3 19h1M8 5h13M8 12h13M8 19h13',
  data: 'M21 6c0 5-18 5-18 0s18-5 18 0zM3 6v12c0 5 18 5 18 0V6M3 12c0 5 18 5 18 0',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3q-1 1-1 2M12 17h.01',
  close: 'M5 5l14 14M5 19L19 5',
  down: 'M6 9l6 6 6-6', left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
  spike: 'M12 2l8 12-8 8-8-8zM8 13h8l-4 4z',
  shield: 'M12 2l8 3v7q0 5-8 10-8-5-8-10V5z',
  kill: 'M7 16c-7-4-4-14 5-14s12 10 5 14v5H7zM8 11h1M15 11h1M12 17v4',
  elim: 'M3 3l6 2 11 12-3 3L5 9zM14 19l5-5M4 18l5-5M5 15l4 4M14 9l5-5',
  burst: 'M12 2v5M12 17v5M2 12h5M17 12h5M5 5l4 4M15 15l4 4M5 19l4-4M15 9l4-4',
  check: 'M4 12l5 5L20 6',
  duelist: 'M4 12L14 2l-2 6h7L8 22l3-9H4z',
  initiator: 'M3 17L12 5l9 12-9-4zM12 14v7',
  controller: 'M2 12l5-8h10l5 8-5 8H7zM2 12h20M12 5l-3 7 3 7 3-7z',
  sentinel: 'M4 5l8-3 8 3-2 10-6 7-6-7zM8 8h8l-4 7z',
  unknown: 'M12 3l9 9-9 9-9-9zM12 9v6',
  attack: 'M3 18L12 4l9 14-9-4zM12 17v4',
  defend: 'M4 4h16v10l-8 7-8-7zM8 8h8',
  gun: 'M2 8h14v1h6v2h-9l-2 5H8l1-5H7l-3 3H2z',
  download: 'M12 3v13M7 11l5 5 5-5M4 16v5h16v-5',
  rotate: 'M4 12a8 8 0 1 1 8 8M4 12V5M4 12h7',
  image: 'M3 4h18v16H3zM3 17l5-5 4 4 4-6 5 7M8 8h1',
} as const
export type Icon = keyof typeof glyphs
export function svg(icon: Icon, size = 18): string {
  const solid = icon === 'play' || icon === 'pause' || icon === 'gun'
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${solid ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${glyphs[icon]}"/></svg>`
}
export function roleIcon(role?: string) {
  const key = role?.toLowerCase()
  return key === 'duelist' || key === 'initiator' || key === 'controller' || key === 'sentinel' ? key : 'unknown'
}
