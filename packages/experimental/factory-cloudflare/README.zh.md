---
description: "工厂的原生 Cloudflare 集成：保存在 harness home 中的部署连接、通过 wrangler 对已完成应用的原生部署，以及 serverless Workers 重构。"
kind: "package-reference"
---

# @artifork/experimental-factory-cloudflare

[English](README.md) | 中文

## 摘要

本包将目录层的发布决策变成真实的部署与真实的 serverless 结构。`cloudflare_connect` 把 API token 和账户 ID 存入 harness home —— 即 `$ARTIFORK_HOME/factory/cloudflare-connection.json`，权限 0600，绝不落在任何 checkout 里 —— 存储前先通过 Cloudflare API v4 验证 token 处于激活状态且恰好能访问该账户。`cloudflare_deploy` 原生执行 `factory_publish` 为已完成应用记录的托管清单：它重新检查每一条发布前置条件（spawn 记录、完成状态、cloudflare 目标、干净的 checkout、web 表面），验证连接，在应用 checkout 内运行安装与构建，然后用 `wrangler pages deploy` 上传构建产物，凭据只通过进程环境变量传递。`factory_remix` 把已完成的应用重构为规范的 Cloudflare Workers 项目 —— 一个包含 `wrangler.jsonc` 清单、带类型的 modules 格式 fetch handler、面向 web 表面的 ASSETS 静态绑定以及独立 dev/deploy 脚本的 `worker/` 目录 —— 并以一次工厂提交落盘。所有机制都是文件、git、HTTP 与子进程操作；本包不含任何模型判断。

## 目录

- [Use this package（使用本包）](#use-this-package)
- [Understand the implementation（理解实现）](#understand-the-implementation)
- [Model Experience（模型体验）](#model-experience)
- [Known Limitations and Deferred Work（已知限制与暂缓工作）](#known-limitations-and-deferred-work)

## 使用本包

把本包作为插件注册进工厂母体，它会贡献三个工具和一段静态策略。插件接受两个配置键：`repositoryPath`，其服务的工厂 checkout（默认进程工作目录，拒绝空值）；`appsDir`，其子目录为衍生应用的目录（默认 `apps`，相对于 `repositoryPath`）。插件在 mutation 克隆内是惰性的：克隆从不连接、部署或重构自身，与 factory 和 catalog 包的角色门控注册保持一致。连接文档位于所有 checkout 之外，因此发布、提交与 spawn 永远不会把 token 带进任何仓库。

`cloudflare_connect` 需要 `apiToken` 与 `accountId`，对两者做 API 验证（token 激活、账户可达），并把修剪后的组合存入 harness home。`cloudflare_deploy` 需要一个已按 `cloudflare` 目标发布的应用的 `appPath`；它会拒绝其他一切情况，并在 wrangler 输出预览 URL 时报告 Pages 项目与该 URL。`factory_remix` 需要一个已完成应用的 `appPath`；它会拒绝脏树或未完成的应用，并以确定的工厂身份提交生成的 worker 项目。

## 理解实现

连接就是 harness home（由 `resolveArtiforkHome` 解析：先 `$ARTIFORK_HOME` 再 `~/.artifork`）中的一个普通 JSON 文档，以仅属主权限原子写入，且任何工具输出都从不回显它。验证遵循 API v4 信封契约：`success: false` 时以 API 自身的错误码失败，非激活 token 在账户查询之前就失败，而账户查询必须返回配置的确切 ID。部署管线复用目录层自身的推导 —— `deriveStatus`、`detectSurface` 与已提交的 `PUBLISH_RECORD.json` —— 因此一次部署与目录层对应用状态的判断永远不会分歧。`wrangler` 调用继承进程环境并附加 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`，因此 token 永远不出现在 argv、文件或日志里。重构生成一个独立的 worker 项目：带净化项目名的 `wrangler.jsonc`、含 `/api/health` JSON 路由且回退到 ASSETS 绑定（headless 应用则为 JSON 404）的 `ExportedHandler<Env>` 入口 `index.ts`、带 `wrangler dev` 与 `wrangler deploy` 脚本的私有 package 清单、严格独立 tsconfig，以及一份简短 README。

## 模型体验

模型会在系统提示中看到 Cloudflare 策略：向人类索取 token 与账户 ID，用 `cloudflare_connect` 存储，然后对真实部署运行 `cloudflare_deploy`，或对 serverless 结构运行 `factory_remix`；绝不回显或提交 token，也绝不在 `cloudflare_deploy` 报告其 URL 之前声称部署已经发生。确认信息会指明验证过的账户、存储的连接路径、Pages 项目、预览 URL，或重构出的 worker 目录及其提交。token 不会出现在任何渲染输出中。

## 已知限制与暂缓工作

部署管线使用目录层记录的命令构建（`pnpm install --frozen-lockfile` 与 web bundle 构建），因此要求工厂环境中具备可用的 pnpm 与网络访问。headless 应用不做原生部署；目录层的 hostinger 清单仍是它们的路径。重构是一次性改写：除 assets 绑定与健康路由外，它不会把应用代码移植进 worker 入口，也不配置自定义域、路由或 D1/KV 绑定。
