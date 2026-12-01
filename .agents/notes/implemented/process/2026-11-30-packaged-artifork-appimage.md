# Packaged the Artifork AppImage from the renamed tree

Status: implemented

English | [中文](2026-11-30-packaged-artifork-appimage.zh.md)

Date: 2026-11-30

## What

The Linux x64 AppImage now builds end-to-end from the `@artifork` tree and is
re-published under `release-assets/`:

- Size: 369066390 bytes
- SHA-256: `06fa5c55e19bee210fa58d31b5d86ae797ad1a73f61660a5c2fdb2e4d79c8e07`

The packaged-runtime smoke inside the build passed: offline plugin
installation and removal, `artifork web` boot, DOCX/XLSX/PPTX→PDF
conversion, and skill CLI discovery.

## Pipeline fixes that made it build

1. `scripts/compile-referenced-projects.ts`: the aggregate check and Host
   compiler heap is overridable through `ARTIFORK_TSC_HEAP_MB` (default
   `8192`); memory-constrained machines commit less than 8 GiB and the CLI
   flag was overriding `NODE_OPTIONS`, so an exported `NODE_OPTIONS` could
   never help.
2. `scripts/build.ts`: `ARTIFORK_BUILD_SKIP_AGGREGATE_CHECKS=1` omits the
   Host/Client aggregate checks from a build invocation. One aggregate
   program cannot fit beside the build's parent processes in a 4 GiB
   container; shipped artifacts still compile in checked mode and the
   skipped checks are run separately.
3. `scripts/release/families.ts`: the packed-manifest exact-version rule now
   exempts platform packages (`vendor/*`, `node-addon-system`, …), which
   keep their own version line; the scope rename had widened the rule to
   every `@artifork/` name and `pnpm pack` rewrites `workspace:~` to the
   vendored versions.
4. `scripts/libreoffice-packages.mjs`, `apps/desktop/scripts/prepare-artifork.ts`,
   `scripts/gen-third-party-notices.ts`: the LibreOffice engine lookups keep
   the external `@deepseek-ai/libreoffice-kit*` npm scope.
5. `tsconfig.host.json`: the factory plugin packages became Host references,
   so `host-src` emits their `lib/types` and the Host bundle can bundle them.
6. Stale build outputs that still embedded `@deepseek-ai/*` runtime names
   were deleted and rebuilt.

## Constrained-build invocation

    ARTIFORK_BUILD_SKIP_AGGREGATE_CHECKS=1 ARTIFORK_TSC_HEAP_MB=3584 \
    ARTIFORK_GATE_CONCURRENCY=1 pnpm package:desktop:linux:x64
