---
description: "Cross-session model-facing memory: durable profile-scoped notes with keyword-overlap recall, saved and recalled by the model itself through memory_save, memory_search, memory_list, and memory_forget."
kind: "package-reference"
---

# @artifork/memory

English | [中文](README.zh.md)

## Summary

`artifork-memory` closes the harness's biggest hygiene gap: there was no way for a model to carry a durable fact beyond one conversation. The package mounts four model-facing tools over a profile-scoped storage domain. `memory_save` records one self-contained note (fact, preference, decision, environment quirk) with short topic tags; `memory_search` recalls notes by deterministic keyword-overlap scoring — body matches count one, tag matches count three — with no embedding model and no LLM call; `memory_list` shows the most recent notes; `memory_forget` deletes one note by id. Notes live in a `memory` domain (version 1, `per-record` layout) under the profile's storage backend, opened fresh under the profile file lock for every operation, so concurrent harness processes share one consistent store. A composition without a profile or without the `storageDomain` service gets an explicit "persistence requires…" answer from every tool instead of an exception. A system-prompt section teaches the model to save durable facts and to search before acting on anything an earlier conversation may have settled.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin beside the tools service in any composition whose profile mounts domain storage; the tool needs no configuration.

### When to choose it

Choose it whenever conversations should outlive themselves: user preferences, project conventions, environment quirks the model keeps rediscovering. Recall is deliberately keyword-based — deterministic, free, and inspectable — rather than semantic.

### Minimal configuration

```yaml
- name: '@artifork/memory'
```

| Field | Default | Meaning |
|---|---|---|
| (none) | — | The plugin has no configuration fields |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

### Design concept

One declared domain (`defineDomain`, name `memory`, version 1, `per-record` layout) holds a single `notes` table whose records are zod-validated at the durable boundary: `{text, tags, time, session?}`. Every tool operation opens the domain, acts, and closes it under the profile lock (`withFileLock` on `<profile>/memory-notes`), the same discipline the CUA permission store uses. Ids are `note-` plus a random UUID, so callers can cite and forget notes across processes. Recall tokenizes the query into lowercase words of two or more characters, scores each note (tag containment ×3, body containment ×1), and returns the strongest hits, ties breaking by recency.

### Source map

| Path | Role |
|---|---|
| `src/domain.ts` | The `memory` domain spec, note schema, and record type |
| `src/recall.ts` | Pure tokenizer, scorer, and ranker |
| `src/store.ts` | The locked profile-backed store and its degraded answers |
| `src/report.ts` | Pure renderers for saved, searched, listed, and forgotten answers |
| `src/index.ts` | The cordis plugin, four `memory_*` tools, and the prompt section |

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Recall is lexical: paraphrases that share no words do not match. A semantic backend can layer on top of the same domain later.
- Notes are profile-wide; there is no per-workspace or per-project scoping yet.
- The store has no per-note TTL or compaction; `memory_forget` is the only removal path.
