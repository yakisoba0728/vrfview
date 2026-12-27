import { button, el, input } from './ui.js'

type FileHandlers = {
  replay: (files: File[]) => void
  map3d: (files: File[]) => void
  image: (file: File) => Promise<void>
  calibration: (file: File) => Promise<void>
  error: (reason: unknown) => void
}

export function fileControls(handlers: FileHandlers) {
  function open(files: File[], source = '') {
    if (!files.length) return
    const [file] = files
    if (source === 'file3d' || files.some(f => /(?:\.glb$|^maps-manifest\.json$)/i.test(f.name))) handlers.map3d(files)
    else if (source === 'cal-file') void handlers.calibration(file).catch(handlers.error)
    else if (source === 'image-file' || files.length === 1 && /\.(svg|png|webp)$/i.test(file.name)) {
      void handlers.image(file).catch(handlers.error)
    } else handlers.replay(files)
  }

  for (const [trigger, id] of [['open', 'file'], ['map-open', 'image-file'], ['cal-open', 'cal-file'], ['open3d', 'file3d']]) {
    const picker = input(id)
    button(trigger).onclick = () => picker.click()
    picker.onchange = () => {
      const files = Array.from(picker.files ?? [])
      picker.value = ''
      open(files, id)
    }
  }

  let depth = 0
  const drop = el('drop')
  function clear() {
    depth = 0
    drop.hidden = true
  }
  window.addEventListener('dragenter', e => {
    if (!e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    depth++
    drop.hidden = false
  })
  window.addEventListener('dragover', e => e.preventDefault())
  window.addEventListener('dragleave', () => {
    if (depth > 0) depth--
    if (!depth) drop.hidden = true
  })
  window.addEventListener('dragend', clear)
  window.addEventListener('blur', clear)
  window.addEventListener('drop', e => {
    e.preventDefault()
    clear()
    open(Array.from(e.dataTransfer?.files ?? []))
  })
}
