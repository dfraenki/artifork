---
description: "工厂的循环遥测：每个应用的里程碑进度、尝试连败、提交数、年龄与转绿耗时，外加全厂聚合与 JSON 快照路由。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-metrics

[English](README.md) | 中文

## 摘要

本包回答目录层无法回答的问题：*工厂现在怎么样？* `factory_metrics` 遍历配置的应用目录，从每个衍生应用自己的文件与 git 历史推导遥测 —— 从已提交的 `Mutation: M<n>` 标题解析里程碑进度，从克隆的循环状态读取尝试连败，统计提交数、以天计的应用年龄，以及从 spawn 到最后一次绿色提交的耗时 —— 并汇总为全厂聚合（各状态的计数与平均转绿耗时）。当 web 服务器运行时，`/factory/metrics.json` 路由提供同一份快照。所有机制都是文件与 git 操作；本包不含任何模型判断。

## 目录

- [Use this package（使用本包）](#use-this-package)
- [Understand the implementation（理解实现）](#understand-the-implementation)
- [Model Experience（模型体验）](#model-experience)
- [Known Limitations and Deferred Work（已知限制与暂缓工作）](#known-limitations-and-deferred-work)

## 使用本包

把本包作为插件注册进工厂母体，它会贡献一个工具、一段静态策略与一个 web 路由。插件接受两个配置键：`repositoryPath`，它服务的工厂 checkout（默认进程工作目录，拒绝空值）；`appsDir`，其子目录为衍生应用的目录（默认 `apps`，相对于 `repositoryPath`）。插件在 mutation 克隆内是惰性的：克隆从不向自己报告遥测，与 factory 和 catalog 包的角色门控注册保持一致。

`factory_metrics` 不接受参数；它为每个可读的衍生应用返回一条记录（无法读取的目录会连同原因进入 `skipped`，绝不静默丢弃）外加聚合值。没有 spawn 记录的应用会被响亮地拒绝；缺少循环状态的应用只报告连败为零且没有转绿时间戳。

## 理解实现

里程碑进度统计应用 git log 中不同的 `Mutation: M<n>` 标题行；转绿时间戳是最近一条 `Mutation:` 提交的提交日期；年龄是 spawn 记录创建时间到现在的整天数；转绿耗时是从 spawn 记录创建到最后一次绿色提交的真实时间距离。状态推导复用 catalog 包自己的逻辑，因此遥测与目录层对应用状态的判断永远不会分歧。web 路由复用同一视图模型，在 catalog 使用的同一连接围栏之后，以 no-store 缓存语义提供 JSON 快照。

## 模型体验

模型会在系统提示中看到遥测策略：在 spawn 之前（工厂健康吗？）、做教练决策之前（连败高意味着循环卡住了）、以及人类询问工厂状况时查阅 `factory_metrics` —— 并且绝不编造数字，因为只有工具输出才算数。渲染输出形如 `- alpha: complete, M2/2 done, streak 0, 3 commits, 2d old, green in 86400s`，外加一条带聚合值的 `TOTAL` 行。

## 已知限制与暂缓工作

遥测完全从每个应用自己的文件与 git 历史推导，因此克隆应用从自己的视角报告，未提交的循环状态只贡献默认值。目前还没有跨工厂 checkout 的机队聚合，也没有历史时间序列；JSON 快照只是某一时刻的截面。
