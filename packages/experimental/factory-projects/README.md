---
description: "The human-facing projects surface: a two-level home at /factory/projects where every project (factory) groups its spawned tools (clones), a per-tool workshop pairing that tool's dedicated mother session with a mission bar and a Code/Changes/Preview/Relay stage, and a birth form that turns 'what tool shall we build?' into a real clone."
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

This package is the human-facing home of the agentic software factory's two-level interface. Level one is the mother: loose chats with no project, where the human plans and asks for new factories. Level two is projects: `GET /factory/projects` renders every project (one factory) with the tools (clones) born inside it, each tool's derived lifecycle status, milestone progress, last green commit, publish decision, and buttons that open the tool's workshop, its live preview, or its code. Every tool's workshop at `GET /factory/tools/<name>` pairs that tool's own dedicated mother session (created on first visit, named `Tool: <name>`, and recorded in the clone's git-excluded home so later visits reuse it) on the left with a mission bar and a four-mode stage on the right — the mission bar shows milestone progress (done/current/pending chips), attempt count, last green commit, and a pause/resume control with the coach pause reason, while the stage offers **Code** (the clone's read-only file tree with line-numbered, syntax-highlighted file content), **Changes** (the recent commit timeline plus a diff against the last green commit), **Preview** (the clone's app running live on its reserved port with reload and device-width controls), and **Relay** (the tool's pending mother-to-clone and clone-to-mother messages, refreshed by polling, peeked without ever consuming, with an unread badge and a composer that sends a real mother-to-clone message) — the same modes a code-assistant iframe shows, plus the factory's own mission controls. The birth form on the projects page turns the birth question ("what tool shall we build?") into a real `spawn_and_mutate` clone inside the chosen project, with one-click goal templates and a live milestone counter so the goal is well-formed before birth. Like the catalog, this layer keeps no state of its own: every fact derives from the clones' own files, git history, and spawn records.

## Use this package

Register the package as a plugin in the factory mother and it contributes the web surface plus one static policy section telling the model where the human-facing surface lives. The plugin accepts two config keys: `repositoryPath`, the factory checkout the surface serves (default the process working directory, empty refused), and `appsDir`, the directory whose subdirectories are spawned tools (default `apps`, relative to `repositoryPath`). A headless composition (no web server) contributes only the policy section.

The surface serves, behind the connection service's Host/Origin fence and browser authentication, all with `no-store` snapshots:

- `GET /factory/projects` — the HTML home: one section per project, one row per tool (status glyph, milestone progress, green commit, publish decision), buttons for the workshop and the live preview, and the birth form.
- `GET /factory/projects.json` — the same facts as JSON.
- `GET /factory/tools/<name>` — the workshop: the tool's dedicated mother session on the left (deep-linked as `/?session=<id>` so the embedded GUI boots straight into that session), the Code/Preview/Relay stage on the right.
- `GET /factory/tools/<name>/tree` — the clone's code tree as JSON (read-only; `.git`, `.mutation-home`, `.rehearsal-home`, and `node_modules` are never descended into; depth and entry budgets apply).
- `GET /factory/tools/<name>/file?path=<clone-relative path>` — one file's text content (read-only, size-capped, binary content refused, every escape outside the clone root refused).
- `GET /factory/tools/<name>/relay` — the tool's pending relay traffic as JSON: `{tool, inbox, outbox}`. A read-only peek (drain, not peek, is the acknowledgment), so the panel never steals a message the clone or the mother has not read yet.
- `POST /factory/tools/<name>/relay` — send a real mother-to-clone message from the workshop's Relay composer: the JSON body's `text` goes through the factory's own `sendMotherMessage`, so the same 8000-character contract and inbox format apply as when the mother sends from chat.
- `GET /factory/tools/<name>/mission` — the tool's derived mission model as JSON: `{tool, paused, pauseReason, milestone, milestonesTotal, attempts, lastGreenCommit, milestones, commits}`. Milestones come from the clone's parsed goal, the attempt count and last green commit from the clone's loop state, and the pause state from the clone's `.coaches/PAUSE` flag; the commit timeline is the clone's recent git history (capped at twelve entries).
- `GET /factory/tools/<name>/diff` — the clone's uncommitted work as JSON: `{tool, from, patch, truncated}`. The patch is `git diff` from the last green commit (falling back to HEAD when no loop state exists yet), capped at six hundred visible lines with an explicit truncation flag.
- `POST /factory/tools/<name>/pause` — set the clone's coach pause flag with a required human reason (the JSON body's `text`); the factory's observers honor this flag exactly as if a coach had paused.
- `POST /factory/tools/<name>/resume` — clear the clone's pause flag so the mutation loop runs again.
- `POST /factory/tools` — the birth form (fields `name`, `project`, `goal`): validates the fields with the same safe-name rules the factory's spawn uses, then runs the real `spawn_and_mutate` clone. Only the mother may forge tools: a clone checkout (one carrying its own spawn record) receives 403. Spawning clones the whole factory checkout, so the response can take minutes.

A clone whose spawn record carries no `project` is its own single-clone project, so a lone tool still gets a page, a workshop, and an MCP identity without any extra configuration.

## Understand the implementation

The view is derived state. One catalog scan produces every tool's lifecycle status (paused beats in-progress beats complete, exactly as the catalog derives it), and each tool's spawn record contributes its project membership and reserved preview port; when a tool's relay holds pending traffic the projects row also shows an unread badge and an in-progress pulse, so the home page doubles as a live heartbeat board. The projects page groups the tools by project, sorting projects and tools by name. The workshop page is one self-contained HTML document: the left pane embeds the composition's own web GUI pointed at the tool's dedicated session (`src="/?session=<id>"`; the GUI honors the boot parameter before any saved selection, so the embedded chat is that tool's specific mother session, not a loose one); the right pane opens with a mission bar (milestone chips with done/current/pending glyphs, the attempt count, the last green commit, and a pause/resume button that writes or clears the clone's coach pause flag with a human reason) and then a four-button toggle (Code/Changes/Preview/Relay) over four panes, where Code fetches the tree JSON and then each file's content from the read-only endpoints and renders it with line numbers and lightweight syntax highlighting, Changes fetches the mission and diff endpoints and renders the commit timeline plus the colorized diff against the last green commit, Preview embeds the clone's live app from the spawn record's port behind reload and device-width controls, and Relay polls the peek endpoint every five seconds — surfacing an unread badge on the tab and in the document title — and renders both mailboxes' pending messages, with a composer that posts to the relay endpoint so the human can send a real mother-to-clone message without leaving the workshop. The tree walk enforces its budgets (six levels deep, five hundred entries), refuses to descend into heavy or private directories, and truncates visibly; the file reader refuses absolute paths, `..` escapes, null bytes, directories, oversized files, and binary content, and the code renderer escapes every line before highlighting and caps long files. Birth spawns through the factory package's real `spawnClone`, so every guarantee — clean-checkout proof, remote cut, isolated home, pre-created profile, reserved port, baseline commit — applies unchanged.

## Model Experience

The model sees one policy section in its system prompt: when the human asks where to see or open the tools, point at `/factory/projects` instead of describing paths. The surface itself is human-facing; the model needs no tool to read it, because the catalog already exposes the same facts as tools. The birth form is the human's direct way to answer the birth question without typing a prompt at all — the tool name and mutation goal fields map one-to-one onto `spawn_and_mutate`'s arguments, one-click goal templates fill a well-formed milestone structure, and a live counter shows how many milestones and criteria the goal will parse into before the clone is born.

## Known Limitations and Deferred Work

Phase 2 scope: each tool's workshop runs on a dedicated mother session (created lazily by the host session controller when the workshop is first served; without a host controller the chat falls back to the GUI's default view), and the relay tab visualizes the marked mother-to-clone traffic read-only. The code tree is read-only; editing a clone's files from the workshop is deferred. The mission bar and relay composer give the human push channels (pause, resume, and mother-to-clone messages), but the relay is still polled, not streamed. The code viewer caps rendered files at two thousand lines and the diff view caps the patch at six hundred lines, both truncated visibly. Spawning through the form is synchronous and clones the whole checkout, so large factories will want an asynchronous birth flow later. The preview stage requires the clone's web profile to actually run; a tool whose loop never started shows the reserved port but nothing listening behind it.
