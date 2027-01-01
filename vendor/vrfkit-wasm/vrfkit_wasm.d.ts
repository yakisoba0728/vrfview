/* tslint:disable */
/* eslint-disable */

export type Progress = (phase: 1 | 2 | 3, done: number, total: number) => void;
export type ReadAt = (offset: number, length: number) => Uint8Array;
export function convert_vrf_to_vrfview_json(
fileBytes: number, readAt: ReadAt, progress: Progress, redact?: true
): Uint8Array;
export function inspect_vrf_json(fileBytes: number, readAt: ReadAt, redact?: true): string;
export function validate_vrf_json(fileBytes: number, readAt: ReadAt, progress?: Progress, redact?: true): string;
export function gameplay_vrf_json(fileBytes: number, readAt: ReadAt, progress?: Progress, redact?: true): string;



export function abi_version(): number;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly abi_version: () => number;
    readonly convert_vrf_to_vrfview_json: (a: any, b: any, c: any, d: any) => [number, number, number];
    readonly inspect_vrf_json: (a: any, b: any, c: any) => [number, number, number, number];
    readonly validate_vrf_json: (a: any, b: any, c: any, d: any) => [number, number, number, number];
    readonly gameplay_vrf_json: (a: any, b: any, c: any, d: any) => [number, number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
