---
description: "The model-facing factory_message_clone, factory_clone_messages, and factory_edit_clone_file tools: a file-backed mother↔clone dialogue channel plus a web console that talks to clones, pauses or resumes their loops, and writes into their checkouts, for users and maintainers of the software factory."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-link

English | [中文](README.zh.md)

## Summary

This package is the dialogue layer of the agentic software factory: it gives the factory mother a direct, durable channel to every spawned application. The channel is two JSONL mailboxes inside each clone's git-excluded mutation home — `inbox.jsonl` carries mother→clone instructions, `outbox.jsonl` carries clone→mother reports — so plain file IO on one machine carries the whole conversation: it works even while the clone's web server is down and survives restarts of both sides. The mother writes through three model-facing tools (`factory_message_clone`, `factory_clone_messages`, `factory_edit_clone_file`) and a human writes through the web console (`GET /factory/console` plus `/factory/console.json` and three POST actions: send a message, pause or resume the loop, write a file). The clone consumes its side without any tool: the mutation-loop skill instructs the loop to drain the inbox at every round start and append a bounded report to the outbox after every round. All mechanics are file, directory, and HTTP operations; no model judgment lives in this package.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

Register the package as a plugin in the factory mother and it contributes the three link tools plus one static policy section describing when to use each. The plugin accepts two config keys: `repositoryPath`, the factory checkout the link serves (default the process working directory, empty refused), and `appsDir`, the directory whose subdirectories are spawned applications (default `apps`, relative to `repositoryPath`). The plugin is inert inside a mutation clone: a clone never drives the link with tools — its loop reads the mailboxes as plain files, matching the role-gated registration of the factory package. When the composition also runs the web server and connection services, the plugin additionally registers the console page, the JSON view, and the three POST routes; all sit behind the connection service's Host/Origin fence and browser authentication, and every POST answer is JSON with action errors as 400 responses rather than server crashes. A headless composition (no web server) simply serves no routes — the tools work unchanged.

`factory_message_clone` requires an `app` and a non-empty `text` and appends one inbox message; the clone reads it at the next round start. `factory_clone_messages` requires an `app` and takes an optional `clear`; it returns the outbox oldest-first and, with `clear`, removes the box after reading. `factory_edit_clone_file` requires an `app`, a clone-relative `path`, and string `content`; it refuses absolute paths, anything escaping the checkout, and the two protected roots `.git` and `.mutation-home`, and the write it performs stays uncommitted. The console's POST routes accept the same shapes: `/factory/console/message` `{app, text}`, `/factory/console/pause` `{app, paused}`, and `/factory/console/file` `{app, path, content}`, with every application name validated against traversal (`.` and `..` refused).

## Understand the implementation

The link is append-only JSONL with one mailbox per direction. Appends create the link directory on demand and store `{from, text, at}` records with the text trimmed and a loud error on an empty body; reads fail loud on a malformed line or an invalid author, so a corrupt mailbox is never silently half-read, and a missing mailbox simply reads as empty. Draining the inbox removes the file only when it held messages, so an empty drain touches nothing. The console view is derived state: for every directory under the apps dir with a spawn record it parses the frozen goal, loads the clone's loop state for the current milestone, checks the coach pause flag, and merges both mailboxes into one thread ordered by timestamp. The pause action writes or removes the same `.coaches/PAUSE` flag the observer layer uses, so an already-running round finishes before the pause takes effect. File writes resolve the requested path inside the clone and reject `.git` and `.mutation-home` roots, keeping the mother out of the clone's git database and away from the channel itself; because the write is a plain working-tree edit, the clone's next green checkpoint commits it as the clone's own work and the mother never appears in the clone's git history.

## Model Experience

The model sees the link policy in its system prompt: use `factory_message_clone` to redirect a running clone (never to change its frozen goal), read its account with `factory_clone_messages` and clear the outbox once absorbed, and prefer telling the clone what to change over editing directly — `factory_edit_clone_file` exists for surgical fixes. Tool renders are plain text: a queue confirmation naming the clone and the timestamp, a threaded report listing (`- [timestamp] clone: ...`) or an explicit empty state, and a write confirmation that names the path and reminds that the write stays uncommitted until the clone's next green checkpoint. The human watches and drives the same channel on the `/factory/console` page: each spawned application is a card with its pause state, milestone progress, a preview link on its reserved port, its read-only goal, the merged dialogue thread, a message form, a pause/resume button, and a file editor — the user and the model write into the same inbox the clone reads.

## Known Limitations and Deferred Work

The link is one machine's filesystem: there is no remote transport, no acknowledgment protocol beyond the clone's outbox reports, and no delivery guarantee beyond the next round start — a message written mid-round waits for the following one. The console's forms are plain HTML posts (no JavaScript), so writing a file means pasting its full content. Message ordering across the two mailboxes relies on ISO timestamp comparison, which is fine for one writer per side but does not attempt cross-host clock coordination.
