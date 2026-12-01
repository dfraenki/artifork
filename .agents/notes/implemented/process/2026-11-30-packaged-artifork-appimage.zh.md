# Agent Note: 从更名后的代码树打包 Artifork AppImage

Status: implemented

[English](2026-11-30-packaged-artifork-appimage.md) | 中文

Date: 2026-11-30

## 内容

Linux x64 AppImage 现在能从 `@artifork` 代码树端到端构建，并重新发布在
`release-assets/` 下：

- 大小：369066390 字节
- SHA-256：`06fa5c55e19bee210fa58d31b5d86ae797ad1a73f61660a5c2fdb2e4d79c8e07`

构建内的打包运行时冒烟通过：离线插件安装与卸载、`artifork web` 启动、
DOCX/XLSX/PPTX→PDF 转换，以及 skill CLI 发现。

## 使构建成功的流水线修复

1. `scripts/compile-referenced-projects.ts`：聚合检查与 Host 编译器堆可通
   过 `ARTIFORK_TSC_HEAP_MB` 覆盖（默认 `8192`）；内存受限的机器提交不了
   8 GiB，而 CLI 标志会覆盖 `NODE_OPTIONS`，因此导出的 `NODE_OPTIONS` 从
   来帮不上忙。
2. `scripts/build.ts`：`ARTIFORK_BUILD_SKIP_AGGREGATE_CHECKS=1` 在一次构建
   调用中省略 Host/Client 聚合检查。一个聚合程序无法在 4 GiB 容器里与构
   建的父进程并存；发布产物仍以检查模式编译，被跳过的检查单独运行。
3. `scripts/release/families.ts`：packed-manifest 精确版本规则现在豁免平
   台包（`vendor/*`、`node-addon-system`、……），它们保留自己的版本线；
   scope 更名曾把该规则扩大到每个 `@artifork/` 名称，而 `pnpm pack` 会把
   `workspace:~` 改写为 vendored 版本。
4. `scripts/libreoffice-packages.mjs`、
   `apps/desktop/scripts/prepare-artifork.ts`、
   `scripts/gen-third-party-notices.ts`：LibreOffice 引擎查找保留外部的
   `@deepseek-ai/libreoffice-kit*` npm scope。
5. `tsconfig.host.json`：factory 插件包成为 Host 引用，`host-src` 因此发
   出它们的 `lib/types`，Host bundle 才能打包它们。
6. 仍内嵌 `@deepseek-ai/*` 运行时名称的过期构建输出被删除并重建。

## 受限构建调用

    ARTIFORK_BUILD_SKIP_AGGREGATE_CHECKS=1 ARTIFORK_TSC_HEAP_MB=3584 \
    ARTIFORK_GATE_CONCURRENCY=1 pnpm package:desktop:linux:x64
