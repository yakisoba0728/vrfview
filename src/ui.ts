export function el<T extends HTMLElement = HTMLElement>(id: string) {
  const node = document.getElementById(id)
  if (!node) throw new Error('Missing control ' + id)
  return node as T
}
export const button = (id: string) => el<HTMLButtonElement>(id)
export const input = (id: string) => el<HTMLInputElement>(id)
export const select = (id: string) => el<HTMLSelectElement>(id)
export function active(node: HTMLElement, value: boolean) {
  node.classList.toggle('active', value)
  node.setAttribute('aria-pressed', String(value))
}
export const escapeHTML = (value: unknown) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export function setDisabled(id: string, disabled: boolean, title?: string) {
  const node = button(id)
  if (node.disabled !== disabled) node.disabled = disabled
  if (title !== undefined && node.title !== title) node.title = title
}

export function setText(id: string, value: string) {
  const node = el(id)
  if (node.textContent !== value) node.textContent = value
}

export function image(icon: HTMLImageElement | undefined, kind: string, label: string, title = label) {
  if (!icon) return ''
  return `<img class="${kind}-image" src="${escapeHTML(icon.src)}" alt="${escapeHTML(label)}" title="${escapeHTML(title)}" draggable="false">`
}
