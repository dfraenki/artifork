/**
 * Virtual root of the worker host's in-memory filesystem. Kept
 * in one module so the process shim, the path/os shims, and the VFS image
 * collector cannot drift apart.
 */

/** Virtual filesystem root; `process.cwd()` and every absolute path start here. */
export const ARTIFORK_ROOT = '/artifork'

/** `$ARTIFORK_HOME`: durable-state directory inside the image. */
export const ARTIFORK_HOME = `${ARTIFORK_ROOT}/home`

/** Flat, symlink-free package tree resolved by the worker module loader. */
export const ARTIFORK_NODE_MODULES = `${ARTIFORK_ROOT}/node_modules`

/** Image configuration directory: the VFS manifest and the shipped agent presets. */
export const ARTIFORK_CONFIG = `${ARTIFORK_ROOT}/config`

/** Default (empty) workspace directory. */
export const ARTIFORK_WORKSPACE = `${ARTIFORK_ROOT}/workspace`

/** Temporary directory reported by `os.tmpdir()`. */
export const ARTIFORK_TMP = `${ARTIFORK_ROOT}/tmp`
