---
description: "The factory MCP endpoint: expose Artifork itself and every spawned application over the Model Context Protocol, so external clients can list apps, talk to clones, read their goal, dialogue, and status, write into their checkouts, and pause or resume their loops, for users and maintainers of the software factory."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-mcp

English | [中文](README.zh.md)

## Summary

This package turns the software factory into an MCP server: Artifork itself, and through it every project and every spawned clone, exposed over the Model Context Protocol so any external MCP client — another agent, an IDE, a chat app — can work with the factory as a peer. The shape mirrors the factory's: Artifork holds projects, each project is one factory of clones, and every clone is a usable tool — the registry exposes one `clone_<app>` capability tool per clone that sends the clone a task and returns its report, beside the management surface (`artifork_apps`, `artifork_projects`, `artifork_clone_status`, `artifork_message_clone`, `artifork_clone_messages`, `artifork_edit_clone_file`, `artifork_pause_clone`) and MCP resources with each clone's frozen goal, merged dialogue thread, and live status under `artifork://apps/<app>/{goal,thread,status}`. A config `scope` pins the endpoint to one project's clones (`project:<name>`) or a single clone (the app name). All mechanics are JSON-RPC, file, and directory operations over the factory-link channel; no model judgment lives in this package.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

Register the package as a plugin in the factory mother and, when the composition runs the web server and connection services, it serves the MCP endpoint at `/factory/mcp`; point any MCP client that speaks Streamable HTTP at `http://127.0.0.1:<port>/factory/mcp`. The plugin accepts three config keys: `repositoryPath` (default the process working directory, empty refused), `appsDir` (default `apps`, relative to `repositoryPath`), and `scope` — unset or empty exposes the whole factory with every project and clone, `project:<name>` exposes only that project's clones, and a spawned application's name pins the endpoint to that one clone-tool (tools lose the `app` argument and refuse foreign names). The plugin is inert inside a mutation clone: a clone never serves the factory's own MCP endpoint. A headless composition (no web server) serves no endpoint — nothing else changes.

The tools reuse the factory-link channel, so external clients drive exactly what the console and the mother's tools drive: `artifork_apps` lists every spawned app with milestone progress, pause state, and preview port; `artifork_clone_status` reports one app plus its recent dialogue; `artifork_message_clone` queues an instruction in the clone's inbox (read at the clone's next round start); `artifork_clone_messages` reads the clone's outbox reports with an optional `clear`; `artifork_edit_clone_file` writes one file into the clone's checkout (stays uncommitted until the clone's next green checkpoint; `.git` and `.mutation-home` refused); `artifork_pause_clone` writes or clears the coach pause flag. Every tool failure surfaces as an MCP `isError` tool result with the reason as text — the endpoint itself never crashes on a bad call.

## Understand the implementation

The wire protocol is hand-rolled stateless Streamable HTTP: each POST carries one JSON-RPC 2.0 message, requests get one JSON response, notifications get `202 Accepted`, and the endpoint refuses anything else with `405`. `initialize` echoes the client's requested protocol version and reports the `tools` and `resources` capabilities plus server instructions; `tools/list` reads the registry fresh on every call; `tools/call` validates parameters with JSON-RPC `-32602` errors and converts tool throws into `isError` results, even for non-`Error` throws; `resources/list` and `resources/read` derive from the same console view the web console renders, so an MCP client and the human console always see the same facts. No sessions and no server-side state exist — the whole server is one pure function from request to response, which is what makes it safe behind the shared connection fence. The status document is the one place the endpoint trims: it carries the preview port but not the origin-relative preview URL, because the MCP endpoint has no browser origin to rebuild it against. An end-to-end test connects the official Model Context Protocol client over real HTTP and drives tools and resources through the wire.

## Model Experience

An external model connected through MCP sees the server's instructions first: Artifork is the software factory; its projects are factories of clones, and every clone is one of the model's tools: call `clone_<app>` with a task and get its report. List apps and projects, talk to a clone directly, and read its goal, dialogue, and status as resources. Tool outputs are plain text shaped for a model: an app listing (`- piano: M2/5, running, preview port 34678`, or an explicit empty state), a status report with the recent dialogue as `- [timestamp] author: text` lines, queue and write confirmations that name the app and remind that file writes stay uncommitted until the clone's next green checkpoint. Failures are instructive rather than fatal: an unknown app names what was not found, a foreign app in a scoped server names the scope, and an unsafe path explains the refusal — an external agent can correct itself from any error message without a human.

## Known Limitations and Deferred Work

The endpoint is read/write for one machine's filesystem through the factory-link channel — there is no authentication beyond the composition's connection fence, no per-client authorization, and no remote transport; expose it beyond localhost at your own risk. A stdio wrapper for desktop MCP hosts is deferred. The tools expose the factory's own surface, not each clone's internal tool layer — driving a clone's own tools means talking to it through its inbox. Resources are read fresh per call; there is no subscription or change notification (`listChanged` is always false).
