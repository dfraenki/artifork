# artifork-harness (Artifork) 0.2.2-alpha.2 — Linux x64 AppImage

The one-click desktop build exceeds GitHub's 100 MB per-file limit, so the
AppImage is stored split into 90 MB parts. Reassemble it with:

    cd release-assets/artifork-harness-0.2.2-alpha.2-linux-x86_64
    cat artifork-harness-0.2.2-alpha.2-linux-x86_64-unsigned.AppImage.part-* \
      > artifork-harness-0.2.2-alpha.2-linux-x86_64-unsigned.AppImage
    chmod +x artifork-harness-0.2.2-alpha.2-linux-x86_64-unsigned.AppImage
    ./artifork-harness-0.2.2-alpha.2-linux-x86_64-unsigned.AppImage

- Size: 369066390 bytes
- SHA-256: 06fa5c55e19bee210fa58d31b5d86ae797ad1a73f61660a5c2fdb2e4d79c8e07
- Unsigned local build (no auto-update feed). Rebuild with
  `pnpm package:desktop:linux:x64` from the repository root.
- Verified by the packaged-runtime smoke: CLI, `artifork web`, DOCX/XLSX/PPTX→PDF
  conversion and skill discovery all pass inside the packaged image.
