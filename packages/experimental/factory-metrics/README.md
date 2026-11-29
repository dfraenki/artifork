---
description: "The factory's loop telemetry: per-application milestone progress, attempt streaks, commit counts, age, and time-to-green, with the factory-wide aggregate and a JSON snapshot route."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-metrics

English | [中文](README.zh.md)

## Summary

This package answers the question the catalog cannot: *how is the factory doing?* `factory_metrics` walks the configured apps directory and derives each spawned application's telemetry from its own files and git history — milestone progress parsed from the committed `Mutation: M<n>` subject lines, the red-attempt streak from the clone's loop state, the commit count, the application's age in days, and the time from spawn to the last green commit — and folds them into a factory-wide aggregate (counts per status and the average time-to-green). A `/factory/metrics.json` route serves the same snapshot when the web server runs. All mechanics are file and git operations; no model judgment lives in this package.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

Register the package as a plugin in the factory mother and it contributes one tool, one static policy section, and one web route. The plugin accepts two config keys: `repositoryPath`, the factory checkout it serves (default the process working directory, empty refused), and `appsDir`, the directory whose subdirectories are spawned applications (default `apps`, relative to `repositoryPath`). The plugin is inert inside a mutation clone: a clone never reports its own telemetry to itself, matching the role-gated registration of the factory and catalog packages.

`factory_metrics` takes no arguments; it returns one entry per readable spawned application (unreadable directories are reported in `skipped` with their reason, never silently dropped) plus the aggregate. Applications without a spawn record are refused loudly; an application whose loop state is missing simply reports streak zero and no last-green timestamp.

## Understand the implementation

Milestone progress counts distinct `Mutation: M<n>` subject lines in the application's git log; the last-green timestamp is the commit date of the most recent `Mutation:` commit; age is the whole days between the spawn record's creation and now; time-to-green is the wall-clock distance from the spawn record's creation to that last-green commit. Status derivation reuses the catalog package's own logic, so metrics and the catalog can never disagree about an application's state. The web route reuses the same view model and serves the JSON snapshot with no-store cache semantics behind the same connection fence the catalog uses.

## Model Experience

The model sees the metrics policy in its system prompt: consult `factory_metrics` before spawning (is the factory healthy?), before coaching decisions (a high streak means the loop is stuck), and when the human asks how the factory is doing — and never fabricate numbers, because only the tool output counts. Rendered output reads like `- alpha: complete, M2/2 done, streak 0, 3 commits, 2d old, green in 86400s` plus a `TOTAL` line with the aggregate.

## Known Limitations and Deferred Work

Telemetry is derived entirely from each application's own files and git history, so a cloned application reports from its own perspective and an uncommitted loop state contributes defaults. There is no cross-fleet aggregation across factory checkouts and no historical time series yet; the JSON snapshot is point-in-time only.
