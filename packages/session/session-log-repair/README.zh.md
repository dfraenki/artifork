---
description: "面向被损坏的未压缩 JSONL 会话日志的显式抢救修复：扫描、备份、截断到可恢复前缀，并精确报告保留与丢弃的内容。"
kind: "package-reference"
---

# @artifork/session-log-repair

[English](README.md) | 中文

## 概述

`artifork-session-log-repair` 把一个 JSONL 后端拒绝打开的会话日志变成一次深思熟虑、可审计的决策。后端自身会恢复撕裂的尾部，但其可恢复扫描无法吸收的损坏——`turn/end` 之前一条无法解析的记录，或未通过结构准入的记录——会以 `SessionPersistenceCorruptionError` 的形式暴露，且没有绕过的方法。本包复用后端自己的扫描器找到已提交的连续前缀，先备份原始文件，再把日志截断到该前缀，并报告保留的字节数、丢弃的字节数与保留的事件数。外格式头部一律拒绝、原样不动：未来或历史的 generation 必须走迁移，绝不能截断。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

本包是面向单个日志文件的同步工具，不是 Cordis 插件：在后端拒绝某个会话之后，从维护工具、CLI 或恢复工作流中调用它。

### 何时选择

当某个已存会话以 `SessionPersistenceCorruptionError` 打开失败、且该产物值得继续而不是放弃时选择它。保留的前缀在构造上就是 harness 能读回的日志，因为截断点就是后端扫描器自己的已提交字节偏移。

### 最小用法

```ts
import { repairSessionLog } from '@artifork/session-log-repair'

const report = repairSessionLog('/path/to/generation-log.v4.jsonl')
// { status: 'repaired', keptBytes, droppedBytes, events, backupPath }
```

| 字段 | 默认 | 含义 |
|---|---|---|
| `backup` | `true` | 截断前把原始文件复制到同目录的 `<path>.bak`；已存在的备份会被编号，绝不覆盖 |

`status` 为 `clean` 表示整个文件扫描完整且没有写入任何内容。`refused` 表示文件被原样保留、一个字节未动，并带有说明原因的 `reason`：zstd 产物（先重新生成或迁移再修复）、无法读取的头部，或属于迁移路径而非抢救路径的外格式版本。

<a id="understand-the-implementation"></a>
## 理解实现

### 设计理念

一次读取，至多一次写入。扫描器仅由头部行构造；随后事件行以可恢复模式流经它，只提交在本日志格式中能解析、解码并通过校验的记录。无论扫描停在哪里——撕裂的尾部、无法解析的行，或在打开时会拒绝的损坏——扫描器的检查点都会给出抢救截断点：最后一条已提交记录的字节偏移。一次对截断前缀的验证性重扫描守护这次写入；万一验证失败，修复会退回到仅保留头部，因此结果始终可打开。备份复制先于截断完成，除非调用者显式关闭，否则没有任何修复会在没有备份的情况下写入。

### 源码地图

- `src/index.ts` — `repairSessionLog`、报告类型与抢救扫描。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 仅支持未压缩的 `.jsonl` 产物。zstd 压缩的日志被原地拒绝；请先重新生成或迁移产物。
- 抢救截断点在设计上是保守的：日志中任何位置的损坏都会丢弃其后所有记录，即使这些记录本身能干净地扫描。跳过日志中部损坏、恢复成更短的非连续日志，是用安全换字节，刻意不在范围内。
- 逐事件抢救（通过重写修复后的流而不是截断来修复）被延期，直到有部署证明需要它。
