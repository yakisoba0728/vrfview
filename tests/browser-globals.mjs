export function browserGlobal(t, key, descriptor) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, ...descriptor })
  t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key])
}
