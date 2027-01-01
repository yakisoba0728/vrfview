/** Classify the original selection before gzip normalization. No MIME or path inference. */
export const rawCandidate = (name: string) => typeof name === 'string' && /\.vrf(?:\.gz)?$/i.test(name)
export const gzip = (prefix: Uint8Array) => prefix[0] === 31 && prefix[1] === 139
export const MiB = 1024 * 1024
export const confirmBytes = 48 * MiB
export const validSize = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 256 * MiB
