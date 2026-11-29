---
description: "工厂的原生 GitHub 发布：通过环境自身已认证的 gh CLI，把完整应用的 checkout 推送到它自己的私有仓库。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-github

[English](README.md) | 中文

## 摘要

本包让每个工厂产品都拥有自己的版本化家园。`factory_github_push` 通过宿主环境中已认证的 `gh` CLI，把完整应用的 checkout 推送到一个私有 GitHub 仓库：owner 默认取 CLI 的登录名，仓库名默认取净化后的应用名，仓库尚不存在时以私有方式创建，首次推送时接好 `origin` 远端，并以跟踪上游的方式推送当前分支。任何 token 都不会被存储、回显或提交 —— 连接*就是*环境本身。所有机制都是子进程与 git 操作；本包不含任何模型判断。

## 目录

- [Use this package（使用本包）](#use-this-package)
- [Understand the implementation（理解实现）](#understand-the-implementation)
- [Model Experience（模型体验）](#model-experience)
- [Known Limitations and Deferred Work（已知限制与暂缓工作）](#known-limitations-and-deferred-work)

## 使用本包

把本包作为插件注册进工厂母体，它会贡献一个工具与一段静态策略。插件接受一个配置键：`repositoryPath`，它服务的工厂 checkout（默认进程工作目录，拒绝空值）。插件在 mutation 克隆内是惰性的：克隆从不把自己推送到任何地方，与 factory 和 catalog 包的角色门控注册保持一致。

`factory_github_push` 需要一个带 spawn 记录且 git checkout 干净的 `appPath`，并接受可选的 `owner` 与 `repo` 覆盖。它拒绝没有 spawn 记录的应用，在任何命令执行之前拒绝脏 checkout，并在仓库创建或推送被拒时携带 CLI 自己的 stderr 响亮失败。

## 理解实现

管线复用 factory 包自己的门控 —— spawn 记录确认身份，`requireCleanCheckout` 保证安全 —— 之后完全通过可注入的命令运行器工作：没有覆盖时用 `gh api user --jq .login` 解析 owner（空登录响亮失败），`gh repo view` 区分已存在与不存在的仓库，`gh repo create <owner>/<repo> --private` 创建缺失的仓库，`git remote get-url origin` 区分已接好的远端与全新 checkout，`git push -u origin HEAD` 发布当前分支。默认运行器是 `execFile` 的封装，把非零退出解析为结果，只对无法解析的命令拒绝，因此每个失败都带着命令自己的 stderr 浮出。

## 模型体验

模型会在系统提示中看到 GitHub 策略：只在应用完成且实机验证为绿之后调用 `factory_github_push`，只在人类要求 GitHub 家园时调用，并且绝不存储、回显或提交任何 token —— 连接就是环境本身。渲染输出形如 `Pushed alpha to octo-mother/alpha (branch main) (repository created): https://github.com/octo-mother/alpha`。

## 已知限制与暂缓工作

发布依赖工厂环境中已认证的 `gh` CLI；按设计没有回退传输通道，也没有任何形式的 token 存储。针对被推送仓库的 PR 自动化与 webhook 驱动的 CI 暂缓，直到仓库拥有可以对比的稳定上游基底。
