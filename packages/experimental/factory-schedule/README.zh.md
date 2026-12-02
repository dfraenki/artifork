---
description: "为智能体软件工厂提供确定性的定时变异 tick：一个按固定间隔运行的调度器，向每个进行中工具的中继收件箱投递一条普通的母亲到克隆中继消息，让工厂在无人值守时持续变异。默认关闭。"
kind: "package-reference"
---

# @artifork/experimental-factory-schedule

[English](README.md) | 中文

## Summary（摘要）

本包是智能体软件工厂的常态节奏层：在工厂母体的组合运行期间，一个按固定间隔运行的调度器会扫描应用目录，并向每个进行中工具的中继收件箱写入一条普通的母亲到克隆中继消息——即一次*定时变异 tick*。这个 tick 不是特殊通道，也没有任何新机制：它只是一条普通的中继消息，由克隆自身的循环像其他引导信息一样消费，因此工厂可以在夜里、工作间隙或无人看管时持续变异。调度器是完全确定性的（固定间隔，没有 cron 表达式，循环中没有 LLM），并且默认关闭：只有当人类配置了间隔时它才会运行。所有机制均为文件、目录与中继操作；本包不包含任何模型判断。

## Table of Contents（目录）

- [Use this package（使用本包）](#use-this-package)
- [Understand the implementation（理解实现）](#understand-the-implementation)
- [Model Experience（模型体验）](#model-experience)
- [Known Limitations and Deferred Work（已知限制与延后工作）](#known-limitations-and-deferred-work)

## Use this package（使用本包）

把本包作为插件注册到工厂母体的组合中。它接受三个配置项：`repositoryPath`（调度器所服务的工厂检出，默认为进程工作目录，拒绝空值）；`appsDir`（子目录即已生成工具的目录，默认 `apps`，相对 `repositoryPath`）；以及 `intervalMinutes`（两次 tick 之间的分钟数，默认 `0`，表示完全禁用调度器）。使用默认值时，插件仍会贡献其系统提示节，但绝不启动计时器，因此在人类主动开启之前，添加本插件不会改变任何行为。由于 tick 以普通中继消息投递，不需要任何中继配置、端口或网络访问：调度器只向各工具的 `.mutation-home/relay/inbox` 写文件，此外无他。

## Understand the implementation（理解实现）

本插件有三层。tick 层从工厂目录自己的扫描器推导目标——每个派生状态为 `in-progress` 的应用都会收到一个 tick，而 `complete` 与 `paused` 的应用则保持沉默——并为每个目标渲染一条纯文本 tick 消息：点名该工具、说明常态节奏、指出该工具当前所处的里程碑（`You are on M<n>/<total>`），并让模型在继续变异轮次之前先读取任何待处理的母亲引导。调度器层在启动时立即执行一次扫描，之后按间隔逐次扫描；每个 tick 通过一个注入的发送器投递，该发送器默认为 factory 包自己的 `sendMotherMessage`，因此 tick 会以普通的 `[MOTHER → CLONE]` 中继消息落入克隆的收件箱，而单个工具的投递失败会被吞掉，一个损坏的收件箱永远不会中断整轮扫描。插件层贡献面向模型的系统提示节，只在 `intervalMinutes` 大于零时启动调度器，并返回一个在组合关闭时停止计时器的 disposer。

## Model Experience（模型体验）

模型会在系统提示中看到一个常态节奏节：当工具的收件箱中出现定时变异 tick 时，模型把它当作常态节奏——读取任何待处理的引导并继续变异轮次。tick 消息本身刻意保持平静：以 `SCHEDULED MUTATION TICK for <name>` 开头，说明没有任何问题、这是预定的节奏而非警报，并以运行下一轮检查点轮次的指令结尾。对克隆而言，tick 与母亲亲自给它写信毫无区别——这正是设计意图：同样的中继规则，同样的收件箱清空，同样出现在下一次变异检查点报告里的 motherMessages 心跳。

## Known Limitations and Deferred Work（已知限制与延后工作）

调度器基于间隔而非时刻：没有 cron 表达式、没有 RFC 5545 重复规则、也没有"每天凌晨两点"这类时刻表——每 N 分钟一个间隔就是全部模型。当工具的循环不在运行时，tick 会在其收件箱中累积，并在下一次存活的轮次中被一次性消费——这无害（只是一次引导读取），但它不是带优先级的队列。调度器只在插件宿主进程运行时扫描——关闭组合即停止节奏。事件驱动的触发器（新 issue、CI 失败、外部 API 变化唤醒特定工具）被延后；它们需要在这套 tick 投递之上再建一层观察器。
