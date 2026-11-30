---
description: "面向模型的 factory_message_clone、factory_clone_messages 与 factory_edit_clone_file 工具：基于文件的母亲↔克隆对话通道，外加一个与克隆对话、暂停或恢复其循环、并向其检出版写入内容的网页控制台，供软件工厂的用户与维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-link

[English](README.md) | 中文

## Summary（摘要）

本包是智能体软件工厂的对话层：它为工厂母亲提供一条通往每个已生成应用的直接、持久通道。通道是每个克隆的 git 排除目录（mutation home）内的两个 JSONL 邮箱——`inbox.jsonl` 承载母亲→克隆的指令，`outbox.jsonl` 承载克隆→母亲的汇报——因此在单机上，普通的文件 IO 就能承载整个对话：即使克隆的 web 服务器停机它也能工作，并且能在双方重启后存活。母亲通过三个面向模型的工具写入（`factory_message_clone`、`factory_clone_messages`、`factory_edit_clone_file`），人类通过网页控制台写入（`GET /factory/console`，外加 `/factory/console.json` 与三个 POST 动作：发送消息、暂停或恢复循环、写入文件）。克隆侧不需要任何工具即可消费：突变循环技能指示循环在每轮开始时清空收件箱，并在每轮结束后向发件箱追加一条有界的汇报。所有机制均为文件、目录与 HTTP 操作；本包不包含任何模型判断。

## Table of Contents（目录）

- [Use this package（使用本包）](#use-this-package)
- [Understand the implementation（理解实现）](#understand-the-implementation)
- [Model Experience（模型体验）](#model-experience)
- [Known Limitations and Deferred Work（已知限制与延后工作）](#known-limitations-and-deferred-work)

## Use this package（使用本包）

把本包作为插件注册到工厂母亲，它就会贡献三个 link 工具以及一段描述各自使用时机的静态策略小节。插件接受两个配置键：`repositoryPath`，link 所服务的工厂检出版本（默认为进程工作目录，拒绝为空），以及 `appsDir`，其子目录为已生成应用的目录（默认 `apps`，相对于 `repositoryPath`）。插件在突变克隆内部是惰性的：克隆永远不会用工具驱动通道——它的循环把邮箱当作普通文件读取，与 factory 包的角色门控注册一致。当组合还运行 web 服务器与 connection 服务时，插件还会注册控制台页面、JSON 视图以及三个 POST 路由；它们都位于 connection 服务的 Host/Origin 栅栏与浏览器认证之后，每个 POST 的应答都是 JSON，动作错误以 400 响应返回而不是服务器崩溃。无头组合（没有 web 服务器）则不提供任何路由——工具照常工作。

`factory_message_clone` 需要一个 `app` 和非空的 `text`，并追加一条收件箱消息；克隆在下一轮开始时读取它。`factory_clone_messages` 需要一个 `app`，可选 `clear`；它按从旧到新返回发件箱，并在传入 `clear` 时在读取后删除邮箱。`factory_edit_clone_file` 需要一个 `app`、一个克隆相对 `path` 和字符串 `content`；它拒绝绝对路径、任何逃出检出版本的路径，以及 `.git` 和 `.mutation-home` 两个受保护的根，并且它执行的写入保持未提交状态。控制台的 POST 路由接受相同的形状：`/factory/console/message` `{app, text}`、`/factory/console/pause` `{app, paused}`、`/factory/console/file` `{app, path, content}`，每个应用名都会做穿越校验（拒绝 `.` 和 `..`）。

## Understand the implementation（理解实现）

通道是只追加的 JSONL，每个方向一个邮箱。追加操作按需创建 link 目录，存储裁剪过文本、空正文报错的 `{from, text, at}` 记录；读取在遇到畸形行或非法作者时大声失败，因此损坏的邮箱绝不会悄悄被读一半，而缺失的邮箱就直接读作空。清空收件箱只在其中有消息时删除文件，因此空清空不触碰任何东西。控制台视图是派生状态：对于 apps 目录下每个带生成记录的目录，它解析冻结的目标、加载克隆的循环状态得到当前里程碑、检查教练暂停标志，并把两个邮箱按时间戳合并成一个会话线程。暂停动作写入或移除与观察者层相同的 `.coaches/PAUSE` 标志，因此已经在进行的一轮会先完成、暂停随后生效。文件写入会在克隆内部解析请求的路径，并拒绝 `.git` 与 `.mutation-home` 根，让母亲远离克隆的 git 数据库和通道本身；因为该写入只是普通的工作区编辑，克隆的下一个绿色检查点会把它作为克隆自己的工作提交，母亲永远不会出现在克隆的 git 历史里。

## Model Experience（模型体验）

模型会在系统提示里看到 link 策略：用 `factory_message_clone` 重定向一个正在运行的克隆（绝不用它修改冻结的目标），用 `factory_clone_messages` 读取它的汇报并在吸收后清空发件箱，优先告诉克隆要改什么而不是直接编辑——`factory_edit_clone_file` 只为外科手术式的修补而存在。工具渲染为纯文本：点名克隆与时间戳的入队确认、线程化汇报列表（`- [时间戳] clone: ...`）或显式的空状态，以及点名路径并提醒写入在克隆下一个绿色检查点前保持未提交的写入确认。人类在 `/factory/console` 页面上观察并驱动同一条通道：每个已生成应用是一张卡片，带暂停状态、里程碑进度、保留端口上的预览链接、只读目标、合并的对话线程、消息表单、暂停/恢复按钮和文件编辑器——用户与模型写入的是克隆读取的同一个收件箱。

## Known Limitations and Deferred Work（已知限制与延后工作）

通道是单机的文件系统：没有远程传输，除克隆的发件箱汇报外没有确认协议，除下一轮开始外没有投递保证——轮次中途写入的消息要等下一轮才会被读取。控制台的表单是纯 HTML 提交（没有 JavaScript），因此写文件意味着粘贴完整内容。两个邮箱之间的消息排序依赖 ISO 时间戳比较，这对每侧一个写入者足够，但不做跨主机时钟协调。
