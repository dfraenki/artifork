# deepseek-harness (Artifork) 0.2.2-alpha.2 — Linux x64 AppImage

The one-click desktop build exceeds GitHub's 100 MB per-file limit, so the
AppImage is stored split into 90 MB parts. Reassemble it with:

    cd release-assets/deepseek-harness-0.2.2-alpha.2-linux-x86_64
    cat deepseek-harness-0.2.2-alpha.2-linux-x86_64-unsigned.AppImage.part-* \
      > deepseek-harness-0.2.2-alpha.2-linux-x86_64-unsigned.AppImage
    chmod +x deepseek-harness-0.2.2-alpha.2-linux-x86_64-unsigned.AppImage
    ./deepseek-harness-0.2.2-alpha.2-linux-x86_64-unsigned.AppImage

- Size: 369041541 bytes
- SHA-256: 24f7a34c0ea65aba82e9241e1745353960edb951d60706d99ccd8f96ad1f0718
- Unsigned local build (no auto-update feed). Rebuild with
  `pnpm package:desktop:linux:x64` from the repository root.
- Verified by the packaged-runtime smoke: CLI, `dsh web`, DOCX/XLSX/PPTX→PDF
  conversion and skill discovery all pass inside the packaged image.
