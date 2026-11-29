---
description: "The factory's native GitHub publishing: a complete application's checkout pushed to its own private repository through the environment's authenticated gh CLI."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-github

English | [中文](README.zh.md)

## Summary

This package gives every factory product a versioned home of its own. `factory_github_push` pushes a complete application's checkout to a private GitHub repository through the authenticated `gh` CLI of the host environment: the owner defaults to the CLI's login, the repository name to the sanitized application name, the repository is created private when it does not exist yet, the `origin` remote is wired on first push, and the current branch is pushed with upstream tracking. No token is ever stored, echoed, or committed — the connection *is* the environment's own. All mechanics are subprocess and git operations; no model judgment lives in this package.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

Register the package as a plugin in the factory mother and it contributes one tool plus one static policy section. The plugin accepts one config key: `repositoryPath`, the factory checkout it serves (default the process working directory, empty refused). The plugin is inert inside a mutation clone: a clone never pushes itself anywhere, matching the role-gated registration of the factory and catalog packages.

`factory_github_push` requires an `appPath` whose directory carries a spawn record and is a clean git checkout, and accepts optional `owner` and `repo` overrides. It refuses applications without a spawn record, refuses dirty checkouts before touching any command, and fails loud with the CLI's own stderr when repository creation or the push is rejected.

## Understand the implementation

The pipeline reuses the factory package's own gates — the spawn record for identity and `requireCleanCheckout` for safety — then works entirely through an injectable command runner: `gh api user --jq .login` resolves the owner when no override is given (an empty login fails loud), `gh repo view` distinguishes an existing repository from a missing one, `gh repo create <owner>/<repo> --private` creates the missing one, `git remote get-url origin` distinguishes a wired remote from a fresh checkout, and `git push -u origin HEAD` publishes the current branch. The default runner is an `execFile` wrapper that resolves non-zero exits as results and only rejects unresolvable commands, so every failure surfaces with the command's own stderr.

## Model Experience

The model sees the GitHub policy in its system prompt: call `factory_github_push` only after the application is complete and its live verification is green, only when the human asked for a GitHub home, and never store, echo, or commit any token — the connection is the environment's own. Rendered output reads like `Pushed alpha to octo-mother/alpha (branch main) (repository created): https://github.com/octo-mother/alpha`.

## Known Limitations and Deferred Work

Publishing relies on an authenticated `gh` CLI in the factory environment; there is no fallback transport and no token storage of any kind, by design. Pull-request automation and webhook-driven CI against the pushed repositories are deferred until a repository has a stable upstream base to diff against.
