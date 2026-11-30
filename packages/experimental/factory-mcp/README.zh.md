---
description: "工厂 MCP 端点：通过 Model Context Protocol 暴露 Artifork 本身与每一个已生成的应用，让外部客户端能够列出应用、与克隆对话、读取其目标、会话与状态、向其检出版写入内容、暂停或恢复其循环，供软件工厂的用户与维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-mcp

[English](README.md) | 中文

## Summary（摘要）

本包把软件工厂变成一个 MCP 服务器：Artifork 本身，以及通过它暴露的每一个已生成应用与克隆，经由 Model Context Protocol 对外开放，让任何外部 MCP 客户端——另一个智能体、一个 IDE、一个聊天应用——能以对等的身份操作工厂。端点是挂载在组合的 web 服务器上、位于 `/factory/mcp` 的无状态 Streamable HTTP 服务器，处在 connection 服务的 Host/Origin 栅栏之后。其形状与工厂一致：Artifork 持有项目，每个项目就是一座由克隆组成的工厂，而每个克隆都是一件可用的工具——注册表为每个克隆暴露一个 `clone_<app>` 能力工具，把任务发给克隆并取回它的报告；此外还有管理面（`artifork_apps`、`artifork_projects`、`artifork_clone_status`、`artifork_message_clone`、`artifork_clone_messages`、`artifork_edit_clone_file`、`artifork_pause_clone`），MCP resources 则把每个克隆的冻结目标、合并的对话线程与实时状态暴露在 `artifork://apps/<app>/{goal,thread,status}` 之下。配置 `scope` 可把端点钉在某个项目的全部克隆（`project:<name>`）或单个克隆（应用名）上。所有机制都是基于 factory-link 通道的 JSON-RPC、文件与目录操作；本包不包含任何模型判断。

## Table of Contents（目录）

- [Use this package（使用本包）](#use-this-package)
- [Understand the implementation（理解实现）](#understand-the-implementation)
- [Model Experience（模型体验）](#model-experience)
- [Known Limitations and Deferred Work（已知限制与延后工作）](#known-limitations-and-deferred-work)

## Use this package（使用本包）

把本包作为插件注册到工厂母亲，当组合运行 web 服务器与 connection 服务时，它会在 `/factory/mcp` 提供 MCP 端点；把任何支持 Streamable HTTP 的 MCP 客户端指向 `http://127.0.0.1:<port>/factory/mcp` 即可。插件接受三个配置键：`repositoryPath`（默认为进程工作目录，拒绝为空）、`appsDir`（默认 `apps`，相对于 `repositoryPath`），以及 `scope`——未设置或为空时暴露包含所有项目与克隆的完整工厂，`project:<name>` 只暴露该项目的克隆，填入某个已生成应用的名称则把端点钉在那一个克隆工具上（工具去掉 `app` 参数并拒绝外部名称）。插件在突变克隆内部是惰性的：克隆绝不提供工厂自己的 MCP 端点。无头组合（没有 web 服务器）不提供端点——其余一切照旧。

这些工具复用 factory-link 通道，因此外部客户端驱动的正是控制台与母亲的工具所驱动的：`artifork_apps` 列出每个已生成应用的里程碑进度、暂停状态与预览端口；`artifork_clone_status` 报告一个应用及其近期对话；`artifork_message_clone` 向克隆的收件箱排队一条指令（克隆在下一轮开始时读取）；`artifork_clone_messages` 读取克隆的发件箱汇报，可选 `clear`；`artifork_edit_clone_file` 向克隆的检出版写入一个文件（在克隆下一个绿色检查点之前保持未提交；拒绝 `.git` 与 `.mutation-home`）；`artifork_pause_clone` 写入或清除教练暂停标志。每个工具的失败都会以 MCP `isError` 工具结果与原因文本呈现——端点本身绝不会因坏调用而崩溃。

## Understand the implementation（理解实现）

线上协议是手写的无状态 Streamable HTTP：每个 POST 携带一条 JSON-RPC 2.0 消息，请求得到一条 JSON 响应，通知得到 `202 Accepted`，其余一律以 `405` 拒绝。`initialize` 回显客户端请求的协议版本，并报告 `tools` 与 `resources` 能力以及服务器指令；`tools/list` 每次调用都重新读取注册表；`tools/call` 用 JSON-RPC `-32602` 错误校验参数，并把工具抛出的错误转换为 `isError` 结果——即使抛出的不是 `Error` 对象；`resources/list` 与 `resources/read` 从网页控制台渲染的同一个 console 视图派生，因此 MCP 客户端与人类控制台看到的始终是同一份事实。没有会话，也没有服务器端状态——整个服务器就是从请求到响应的一个纯函数，这正是它能安全地置于共享 connection 栅栏之后的原因。status 文档是端点唯一裁剪的地方：它携带预览端口但不携带相对 origin 的预览 URL，因为 MCP 端点没有可用于重建它的浏览器 origin。一个端到端测试通过真实 HTTP 连接官方 Model Context Protocol 客户端，并在整个线上驱动工具与资源。

## Model Experience（模型体验）

通过 MCP 连接的外部模型首先看到服务器指令：Artifork 是软件工厂；列出应用、与克隆对话、读取其汇报、并把其目标、对话与状态作为资源读取。工具输出是为模型塑形的纯文本：应用列表（`- piano: M2/5, running, preview port 34678`，或显式的空状态）、带近期对话（`- [时间戳] author: text` 行）的状态报告、点名应用并提醒文件写入在克隆下一个绿色检查点前保持未提交的入队与写入确认。失败是启发式的而非致命的：未知应用会点名未找到的东西，scoped 服务器中的外部应用会点名作用域，不安全路径会解释拒绝原因——外部智能体可以从任何错误信息中自我纠正，无需人类介入。

## Known Limitations and Deferred Work（已知限制与延后工作）

端点通过 factory-link 通道对单机的文件系统读写——除组合的 connection 栅栏外没有认证，没有按客户端的授权，也没有远程传输；若要暴露到 localhost 之外，风险自负。面向桌面 MCP 宿主的 stdio 包装器被延后。工具暴露的是工厂自身的面，而不是每个克隆的内部工具层——驱动克隆自己的工具意味着通过其收件箱与它对话。资源每次调用都重新读取；没有订阅或变更通知（`listChanged` 恒为 false）。
