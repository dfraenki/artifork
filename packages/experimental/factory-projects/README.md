---
description: "The human-facing projects surface: a two-level home at /factory/projects where every project (factory) groups its spawned tools (clones), a per-tool workshop pairing that tool's dedicated mother session with a Code/Preview/Relay stage, and a birth form that turns 'what tool shall we build?' into a real clone."
kind: "package-reference"
---

# @artifork/experimental-factory-projects

English | [中文](README.zh.md)

## Table of Contents

- [Summary](#summary)
- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Summary

This package is the human-facing home of the agentic software factory's two-level interface. Level one is the mother: loose chats with no project, where the human plans and asks for new factories. Level two is projects: `GET /factory/projects` renders every project (one factory) with the tools (clones) born inside it, each tool's derived lifecycle status, milestone progress, last green commit, publish decision, and buttons that open the tool's workshop, its live preview, or its code. Every tool's workshop at `GET /factory/tools/<name>` pairs that tool's own dedicated mother session (created on first visit, named `Tool: <name>`, and recorded in the clone's git-excluded home so later visits reuse it) on the left with a three-mode stage on the right — **Code** (the clone's read-only file tree plus file content), **Preview** (the clone's app running live on its reserved port), and **Relay** (the tool's pending mother-to-clone and clone-to-mother messages, refreshed by polling and peeked without ever consuming them) — the same modes a code-assistant iframe shows. The birth form on the projects page turns the birth question ("what tool shall we build?") into a real `spawn_and_mutate` clone inside the chosen project. Like the catalog, this layer keeps no state of its own: every fact derives from the clones' own files, git history, and spawn records.

## Use this package

Register the package as a plugin in the factory mother and it contributes the web surface plus one static policy section telling the model where the human-facing surface lives. The plugin accepts two config keys: `repositoryPath`, the factory checkout the surface serves (default the process working directory, empty refused), and `appsDir`, the directory whose subdirectories are spawned tools (default `apps`, relative to `repositoryPath`). A headless composition (no web server) contributes only the policy section.

The surface serves, behind the connection service's Host/Origin fence and browser authentication, all with `no-store` snapshots:

- `GET /factory/projects` — the HTML home: one section per project, one row per tool (status glyph, milestone progress, green commit, publish decision), buttons for the workshop and the live preview, and the birth form.
- `GET /factory/projects.json` — the same facts as JSON.
- `GET /factory/tools/<name>` — the workshop: the tool's dedicated mother session on the left (deep-linked as `/?session=<id>` so the embedded GUI boots straight into that session), the Code/Preview/Relay stage on the right.
- `GET /factory/tools/<name>/tree` — the clone's code tree as JSON (read-only; `.git`, `.mutation-home`, `.rehearsal-home`, and `node_modules` are never descended into; depth and entry budgets apply).
- `GET /factory/tools/<name>/file?path=<clone-relative path>` — one file's text content (read-only, size-capped, binary content refused, every escape outside the clone root refused).
- `GET /factory/tools/<name>/relay` — the tool's pending relay traffic as JSON: `{tool, inbox, outbox}`. A read-only peek (drain, not peek, is the acknowledgment), so the panel never steals a message the clone or the mother has not read yet.
- `POST /factory/tools` — the birth form (fields `name`, `project`, `goal`): validates the fields with the same safe-name rules the factory's spawn uses, then runs the real `spawn_and_mutate` clone. Only the mother may forge tools: a clone checkout (one carrying its own spawn record) receives 403. Spawning clones the whole factory checkout, so the response can take minutes.

A clone whose spawn record carries no `project` is its own single-clone project, so a lone tool still gets a page, a workshop, and an MCP identity without any extra configuration.

## Understand the implementation

The view is derived state. One catalog scan produces every tool's lifecycle status (paused beats in-progress beats complete, exactly as the catalog derives it), and each tool's spawn record contributes its project membership and reserved preview port. The projects page groups the tools by project, sorting projects and tools by name. The workshop page is one self-contained HTML document: the left pane embeds the composition's own web GUI pointed at the tool's dedicated session (`src="/?session=<id>"`; the GUI honors the boot parameter before any saved selection, so the embedded chat is that tool's specific mother session, not a loose one); the right pane is a three-button toggle (Code/Preview/Relay) over three panes, where Code fetches the tree JSON and then each file's content from the read-only endpoints, Preview embeds the clone's live app from the spawn record's port, and Relay polls the peek endpoint every five seconds and renders both mailboxes' pending messages. The tree walk enforces its budgets (six levels deep, five hundred entries), refuses to descend into heavy or private directories, and truncates visibly; the file reader refuses absolute paths, `..` escapes, null bytes, directories, oversized files, and binary content. Birth spawns through the factory package's real `spawnClone`, so every guarantee — clean-checkout proof, remote cut, isolated home, pre-created profile, reserved port, baseline commit — applies unchanged.

## Model Experience

The model sees one policy section in its system prompt: when the human asks where to see or open the tools, point at `/factory/projects` instead of describing paths. The surface itself is human-facing; the model needs no tool to read it, because the catalog already exposes the same facts as tools. The birth form is the human's direct way to answer the birth question without typing a prompt at all — the tool name and mutation goal fields map one-to-one onto `spawn_and_mutate`'s arguments.

## Known Limitations and Deferred Work

Phase 2 scope: each tool's workshop runs on a dedicated mother session (created lazily by the host session controller when the workshop is first served; without a host controller the chat falls back to the GUI's default view), and the relay tab visualizes the marked mother-to-clone traffic read-only. The code tree is read-only; editing a clone's files from the workshop is deferred. There is no push channel to a running clone beyond the checkpoint's waiting-message count; the relay is polled, not streamed. Spawning through the form is synchronous and clones the whole checkout, so large factories will want an asynchronous birth flow later. The preview stage requires the clone's web profile to actually run; a tool whose loop never started shows the reserved port but nothing listening behind it.
