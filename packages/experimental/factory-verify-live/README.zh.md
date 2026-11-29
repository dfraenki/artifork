---
description: "工厂的实机验证：对克隆预留端口上真实运行的预览发起 HTTP 探测，绿色探测作为证据提交进应用 checkout。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-verify-live

[English](README.md) | 中文

## 摘要

本包升级了"绿色"的含义。`factory_verify_live` 真实地探测一个衍生应用正在运行的预览：读取 spawn 记录的预留端口，向预览 URL 发起 HTTP 请求，并探测 remix 约定暴露的 `api/health` 端点。绿色表面 —— HTTP 200 且响应体非空 —— 会作为 `LIVE_VERIFICATION.json` 证据提交进应用的 checkout，让目录层、循环和任何人类之后都能证明应用*真的在服务*，而不只是*能编译*。红色探测同样作为证据报告，但绝不提交。所有机制都是 HTTP、文件与 git 操作；本包不含任何模型判断。

## 目录

- [Use this package（使用本包）](#use-this-package)
- [Understand the implementation（理解实现）](#understand-the-implementation)
- [Model Experience（模型体验）](#model-experience)
- [Known Limitations and Deferred Work（已知限制与暂缓工作）](#known-limitations-and-deferred-work)

## 使用本包

把本包作为插件注册进工厂母体，它会贡献一个工具与一段静态策略。插件接受一个配置键：`repositoryPath`，它服务的工厂 checkout（默认进程工作目录，拒绝空值）。插件在 mutation 克隆内是惰性的：克隆从不验证自己的预览，与 factory 和 catalog 包的角色门控注册保持一致。

`factory_verify_live` 需要一个带 spawn 记录的 `appPath`，并接受可选的 `timeoutMs` 探测预算（默认 5000）。它拒绝没有 spawn 记录的应用，并把红色结果报告为结构化输出：未应答的预览、HTTP 错误状态、或空响应体，各自产生明确的红色原因。只有绿色探测会写入证据。

## 理解实现

探测通过组合的 `AbortSignal` 同时受调用方信号与超时预算约束，读取完整响应体以测量字节数，并在有响应时捕获 content type。绿色要求主表面返回 `HTTP 200` **且**响应体非空；健康端点若存在且成功，则作为附加证据记录。主探测失败即红色报告 —— 应用"未应答" —— 且不再触碰健康端点。证据记录复用 factory 包确定性的 `commitAll`，因此 `LIVE_VERIFICATION.json` 以每个里程碑提交相同的工厂身份落盘，而 `readVerification` 让任何消费者（目录层、教练、人类）都能读回最近一次记录的结果。

## 模型体验

模型会在系统提示中看到实机验证策略：在里程碑转绿之后、发布之前调用 `factory_verify_live`；绿色意味着应用在服务，红色意味着循环必须修复它；红色探测只报告、绝不提交；且在探测通过之前绝不声称应用可用。渲染输出形如 `GREEN: alpha serves HTTP 200 at http://127.0.0.1:41001/ in 12ms (health 200). Evidence committed at abc123 (LIVE_VERIFICATION.json).`

## 已知限制与暂缓工作

验证只探测预留的本地预览；它不探测已部署的 Cloudflare 或 Hostinger URL（部署报告就是那里的证据）。绿色契约是 HTTP 200 且有内容 —— 它还不运行脚本化浏览器检查、可访问性审计或契约测试，那些仍是排练层的职责。
