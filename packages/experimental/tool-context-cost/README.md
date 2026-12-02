---
description: "The model-facing context-cost report: context-window occupancy, retained-surface breakdown, and whole-session provider token usage read from the composition's registered token-meter projections."
kind: "package-reference"
---

# @artifork/tool-context-cost

English | [中文](README.zh.md)

## Summary

`artifork-tool-context-cost` gives the model a `context_cost` tool that reports, in one call, how full its own context is and what it has spent. The report folds three figures from whatever token-meter projections the composition registers — the `contextPressure` occupancy (projected next request when available, last reported request otherwise, with the share of the known context window), the `contextBreakdown` retained-surface composition, and the `contextBreakdown`'s sibling whole-session `tokenUsage` totals. The tool reads registered wire views by name through the session-projection snapshot and validates each at the runtime boundary, so a composition without `@artifork/token-meter` gets an explicit "no meter is registered" answer rather than zeros, and a shape mismatch degrades to absent rather than erroring. A system-prompt section teaches the model when to spend the call: when long context starts hurting its own performance, before large working sets, and after compaction.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin beside the tools service in any composition that also mounts a token meter; the tool needs no configuration.

### When to choose it

Choose it when the model should manage its own context budget instead of only the client UI showing it. The meter itself (`@artifork/token-meter`) stays the sole source of the figures; this package only surfaces them.

### Minimal configuration

```yaml
- name: '@artifork/token-meter'
- name: '@artifork/tool-context-cost'
```

| Field | Default | Meaning |
|---|---|---|
| (none) | — | The tool has no configuration fields |

The registered views decide the report's sections: whatever the composition mounts appears, and everything missing is left out of the report rather than padded with zeros.

<a id="understand-the-implementation"></a>
## Understand the implementation

### Design concept

One consistent read. The tool takes the projection registry's snapshot cut for the caller's session — never a per-key materialization — and reads only the three known wire keys, each gated by its own zod schema at the runtime boundary. Rendering is a pure function (`src/report.ts`), so the wording is testable without cordis, and the section list follows the readings rather than a fixed template. The model-facing answer names the absent meter explicitly so the model can report the composition's blind spot instead of guessing.

### Source map

- `src/index.ts` — the cordis plugin, the tool registration, prompt section, and the runtime read.
- `src/report.ts` — pure report rendering from validated meter readings.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- The occupancy figure is prompt-side only and cannot see a compaction that has not yet been sampled; `projectedTokens` covers the surface movement since the sample, exactly as `contextPressure` defines it.
- Per-step cost attribution (tokens per tool call, per file read) is deferred; the whole-session totals come from the provider usage the meter already folds.
- A dedicated user-facing slash command is deferred until the model-facing tool has proven which figures people ask for.
