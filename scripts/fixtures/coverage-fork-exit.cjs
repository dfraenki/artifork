// Preserve Node's exit before Vitest installs its test-level process.exit guard.
globalThis.__artiforkCoverageFixtureExit = process.exit.bind(process)
