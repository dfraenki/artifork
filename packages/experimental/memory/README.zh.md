---
description: "跨会话的模型侧记忆：持久的、按配置档案隔离的笔记，通过关键词重叠召回；模型自身经由 memory_save、memory_search、memory_list 和 memory_forget 保存与检索。"
kind: "package-reference"
---

# @artifork/memory

[English](README.md) | 中文

## 摘要

`artifork-memory` 补上了本 harness 最大的卫生短板：此前模型无法把一个持久事实带出单个会话。该包在一个按配置档案隔离的存储域之上挂载四个面向模型的工具。`memory_save` 记录一条自包含的笔记（事实、偏好、决策、环境怪癖）并附上简短的主题标签；`memory_search` 以确定性的关键词重叠评分召回笔记——正文命中计 1 分、标签命中计 3 分——不依赖嵌入模型，也不调用 LLM；`memory_list` 列出最近的笔记；`memory_forget` 按 id 删除一条笔记。笔记存放在配置档案存储后端中的 `memory` 域（版本 1、`per-record` 布局）里；每次操作都会在配置档案文件锁之下全新打开该域、执行动作再关闭，因此并发的 harness 进程共享同一个一致的存储。缺少配置档案或缺少 `storageDomain` 服务的组合中，每个工具都会给出明确的"持久化需要……"回答，而不是抛出异常。系统提示词段落教会模型保存持久事实，并在处理任何早前会话可能已定下的事情之前先做检索。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [已知限制与暂缓工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在挂载了域存储的配置档案的组合中，把本插件与 tools 服务并排挂载即可；该工具无需任何配置。

### 何时选择它

只要会话需要超越自身留存——用户偏好、项目约定、模型反复重新发现的环境怪癖——就选择它。召回刻意采用关键词方式：确定、免费、可审查，而非语义式。

### 最小配置

```yaml
- name: '@artifork/memory'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| （无） | — | 该插件没有配置字段 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

### 设计概念

一个声明的域（`defineDomain`，名称 `memory`，版本 1，`per-record` 布局）持有单个 `notes` 表，其记录在持久边界经 zod 校验：`{text, tags, time, session?}`。每个工具操作都会在配置档案锁（`<profile>/memory-notes` 上的 `withFileLock`）之下打开域、执行、再关闭——与 CUA 权限存储相同的纪律。id 为 `note-` 加随机 UUID，调用者可以跨进程引用并遗忘笔记。召回把查询切分为两个及以上字符的小写词，为每条笔记评分（标签包含 ×3、正文包含 ×1），返回最强命中，平局时按新旧排序。

### 源码地图

| 路径 | 职责 |
|---|---|
| `src/domain.ts` | `memory` 域声明、笔记模式与记录类型 |
| `src/recall.ts` | 纯分词器、评分器与排序器 |
| `src/store.ts` | 加锁的档案级存储及其降级回答 |
| `src/report.ts` | 保存、检索、列举与遗忘回答的纯渲染器 |
| `src/index.ts` | cordis 插件、四个 `memory_*` 工具与提示词段落 |

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与暂缓工作

- 召回是词法层面的：不含共同词语的改写无法命中。语义后端可以在同一域之上叠加。
- 笔记是档案级的；尚无按工作区或按项目的作用域。
- 存储没有按笔记的 TTL 或压实；`memory_forget` 是唯一的删除路径。
