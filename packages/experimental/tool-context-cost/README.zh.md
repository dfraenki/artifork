---
description: "面向模型的上下文成本报告：从组合中已注册的 token-meter 投影读取上下文窗口占用率、保留表面构成与全会话供应商标记用量。"
kind: "package-reference"
---

# @artifork/tool-context-cost

[English](README.md) | 中文

## 概述

`artifork-tool-context-cost` 给模型一个 `context_cost` 工具，一次调用即可报告自身上下文的占用程度与已消耗的成本。报告从组合中已注册的 token-meter 投影折叠三个数字——`contextPressure` 占用率（可用时为下一次请求的预测值，否则为最近一次上报的请求值，并带已知上下文窗口的占比）、`contextBreakdown` 保留表面构成，以及与其同源的全会话 `tokenUsage` 总量。该工具通过会话投影快照按名称读取已注册的 wire 视图，并在运行时边界逐一校验：未挂载 `@artifork/token-meter` 的组合会得到明确的"未注册计量器"答复而不是零值，形状不匹配则降级为缺失而非报错。一个系统提示区块教会模型何时值得调用：长上下文开始拖累自身表现时、需要大工作集之前，以及压缩之后。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在同时挂载了 token meter 的任意组合中，把该插件与工具服务一起挂载；此工具无需配置。

### 何时选择

当希望模型自行管理上下文预算、而不只在客户端界面上显示时选择它。计量器本身（`@artifork/token-meter`）仍是这些数字的唯一来源；本包只负责把它们呈现出来。

### 最小配置

```yaml
- name: '@artifork/token-meter'
- name: '@artifork/tool-context-cost'
```

| 字段 | 默认 | 含义 |
|---|---|---|
| （无） | — | 此工具没有配置字段 |

已注册的视图决定报告的区块：组合挂载了什么就出现什么，缺失的部分直接从报告中省略，而不会用零值填充。

<a id="understand-the-implementation"></a>
## 理解实现

### 设计理念

一次一致读取。工具取投影注册表对调用者会话的快照切面——绝不做逐键物化——只读取三个已知的 wire 键，并在运行时边界由各自的 zod schema 把关。渲染是纯函数（`src/report.ts`），因此文案无需 cordis 即可测试，区块列表跟随读数而非固定模板。面向模型的答复会明确指出缺失的计量器，让模型可以报告组合的盲点而不是凭空猜测。

### 源码地图

- `src/index.ts` — cordis 插件、工具注册、提示区块与运行时读取。
- `src/report.ts` — 由校验后的计量读数进行的纯报告渲染。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 占用率数字只反映提示侧，看不到尚未被采样的压缩；`projectedTokens` 覆盖采样之后的表面变动，与 `contextPressure` 的定义一致。
- 逐步成本归因（每次工具调用、每个文件读取的标记数）被延期；全会话总量来自计量器已折叠的供应商标记用量。
- 面向用户的斜杠命令被延期，直到面向模型的工具证明人们关心哪些数字。
