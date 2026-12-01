---
description: "面向人类的项目界面：/factory/projects 两级主页——每个项目（工厂）分组其孵化的工具（克隆），每个工具的工坊把母体聊天与代码/预览/中继舞台配对，以及把“我们要造什么工具？”变成真实克隆的诞生表单。"
kind: "package-reference"
---

# @artifork/experimental-factory-projects

[English](README.md) | 中文

## Table of Contents

- [Summary](#summary)
- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Summary

本包是智能体软件工厂两级界面的面向人类的主页。第一级是母体：不隶属任何项目的自由聊天，人类在这里规划并要求建造新工厂。第二级是项目：`GET /factory/projects` 渲染每个项目（一个工厂）及其内部孵化的工具（克隆），展示每个工具推导出的生命周期状态、里程碑进度、最后一次绿灯提交、发布决定，以及打开工具工坊、实时预览或代码的按钮。`GET /factory/tools/<name>` 处的每个工具工坊，左侧嵌入该工具专属的母体会话（首次访问时创建，命名为 `Tool: <name>`，并记录在克隆的 git 排除目录中以便后续复用），右侧是三模式舞台——**代码**（克隆的只读文件树与文件内容）、**预览**（克隆的应用在其保留端口上实时运行）与**中继**（该工具待处理的母亲→克隆与克隆→母亲消息，通过轮询刷新，只窥视、从不消费）——与代码助手的 iframe 常见的模式一致。项目页上的诞生表单把诞生问题（“我们要造什么工具？”）变成所选项目内一次真实的 `spawn_and_mutate` 克隆。与目录层一样，本层不保存任何自有状态：所有事实都从克隆自己的文件、git 历史与孵化记录推导而来。

## Use this package

把本包作为插件注册进工厂母体，它贡献 Web 界面以及一节静态策略段落，告诉模型这个面向人类的界面在哪里。插件接受两个配置键：`repositoryPath`，界面所服务的工厂检出（默认进程工作目录，拒绝空值）；`appsDir`，其子目录为孵化工具的目录（默认 `apps`，相对 `repositoryPath`）。无 Web 服务器的 headless 组合只贡献策略段落。

界面位于连接服务的 Host/Origin 围栏与浏览器认证之后，全部以 `no-store` 快照提供：

- `GET /factory/projects` — HTML 主页：每个项目一节、每个工具一行（状态徽标、里程碑进度、绿灯提交、发布决定），以及工坊与实时预览按钮和诞生表单。
- `GET /factory/projects.json` — 同样事实的 JSON 形式。
- `GET /factory/tools/<name>` — 工坊：左侧为该工具专属的母体会话（以 `/?session=<id>` 深链，使嵌入的 GUI 直接启动到该会话），右侧为代码/预览/中继舞台。
- `GET /factory/tools/<name>/tree` — 克隆的代码树 JSON（只读；绝不深入 `.git`、`.mutation-home`、`.rehearsal-home` 与 `node_modules`；有深度与条目预算）。
- `GET /factory/tools/<name>/file?path=<克隆相对路径>` — 单个文件的文本内容（只读、限大小、拒绝二进制内容、拒绝一切越出克隆根目录的逃逸）。
- `GET /factory/tools/<name>/relay` — 该工具待处理中继流量的 JSON：`{tool, inbox, outbox}`。只读窥视（确认的是 drain 而非窥视），因此该面板绝不会偷走克隆或母亲尚未读取的消息。
- `POST /factory/tools` — 诞生表单（字段 `name`、`project`、`goal`）：用与工厂孵化相同的安全名称规则校验字段，然后运行真实的 `spawn_and_mutate` 克隆。只有母体可以锻造工具：克隆检出（自带孵化记录者）收到 403。孵化会克隆整个工厂检出，因此响应可能需要数分钟。

孵化记录中没有 `project` 的克隆自成一个单克隆项目，因此孤立的工具同样拥有页面、工坊与 MCP 身份，无需任何额外配置。

## Understand the implementation

视图是推导状态。一次目录扫描产出每个工具的生命周期状态（paused 压过 in-progress 压过 complete，与目录层的推导完全一致），每个工具的孵化记录贡献其项目归属与保留预览端口。项目页按项目分组工具，项目与工具均按名称排序。工坊页是一份自包含 HTML 文档：左窗格嵌入组合自己的 Web GUI 并指向该工具的专属会话（`src="/?session=<id>"`；GUI 在任何已保存选择之前优先尊重该启动参数，因此嵌入的聊天是该工具特定的母体会话，而非自由会话）；右窗格是覆盖三个窗格的三按钮切换（代码/预览/中继），代码窗格从只读端点先取树 JSON、再取每个文件的内容，预览窗格从孵化记录的端口嵌入克隆的实时应用，中继窗格每五秒轮询一次窥视端点并渲染两个邮箱的待处理消息。树的遍历强制其预算（六层深、五百条目），拒绝深入笨重或私有的目录，并显式截断；文件读取器拒绝绝对路径、`..` 逃逸、空字节、目录、超限文件与二进制内容。诞生流程通过工厂包真实的 `spawnClone` 孵化，因此每项保证——干净检出证明、切断远端、隔离的家目录、预创建的配置档、保留端口、基线提交——原样生效。

## Model Experience

模型在系统提示中看到一节策略段落：当人类询问在哪里查看或打开工具时，指向 `/factory/projects` 而不是描述路径。界面本身面向人类；模型无需工具即可读取它，因为目录层早已以工具的形式暴露同样的事实。诞生表单是人类完全不写提示词也能回答诞生问题的直接方式——工具名称与变异目标字段与 `spawn_and_mutate` 的参数一一对应。

## Known Limitations and Deferred Work

第二阶段范围：每个工具的工坊运行在专属母体会话上（由宿主会话控制器在工坊首次被服务时懒创建；没有宿主控制器时聊天回退到 GUI 的默认视图）；中继标签页以只读方式可视化带标记的母亲↔克隆流量。代码树是只读的；从工坊编辑克隆文件推迟。除 checkpoint 的待处理消息计数之外，没有通向运行中克隆的推送频道；中继是轮询的，不是流式的。表单孵化是同步的且克隆整个检出，大型工厂之后会想要异步诞生流程。预览舞台要求克隆的 Web 配置档真的在运行；尚未启动变异循环的工具会显示保留端口，但端口后面什么也没有。
