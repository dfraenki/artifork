---
description: "Deterministic scheduled mutation ticks for the agentic software factory: an interval scheduler that drops an ordinary mother-to-clone relay message into every in-progress tool's inbox, so factories keep mutating without a human awake. Off by default."
kind: "package-reference"
---

# @artifork/experimental-factory-schedule

English | [中文](README.zh.md)

## Summary

This package is the standing-cadence layer of the agentic software factory: while the factory mother's composition runs, an interval scheduler sweeps the apps directory on a fixed cadence and writes one ordinary mother-to-clone relay message — a *scheduled mutation tick* — into each in-progress tool's relay inbox. The tick is not a special channel and carries no new machinery: it is a plain relay message the clone's own loop consumes like any other steering, so a factory keeps mutating through the night, between work sessions, or whenever no human is watching. The scheduler is fully deterministic (a fixed interval, no cron expressions, no LLM in the loop) and is off by default: it only runs when the human configures an interval. All mechanics are file, directory, and relay operations; no model judgment lives in this package.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

Register the package as a plugin in the factory mother's composition. It accepts three config keys: `repositoryPath`, the factory checkout the scheduler serves (default the process working directory, empty refused); `appsDir`, the directory whose subdirectories are spawned tools (default `apps`, relative to `repositoryPath`); and `intervalMinutes`, the number of minutes between ticks (default `0`, which disables the scheduler entirely). With the default the plugin still contributes its system-prompt section but never starts a timer, so adding the plugin changes nothing until the human opts in. Because the tick is delivered as an ordinary relay message, no relay configuration, port, or network access is needed: the scheduler writes files under each tool's `.mutation-home/relay/inbox` and nothing else.

## Understand the implementation

The plugin has three layers. The tick layer derives its targets from the factory catalog's own scanner — every application whose derived status is `in-progress` gets a tick, while `complete` and `paused` applications are left alone — and renders one plain-text tick message per target that names the tool, states the standing cadence, points at the tool's current milestone (`You are on M<n>/<total>`), and tells the model to read any pending mother steering before continuing the mutation rounds. The scheduler layer runs one immediate sweep on start and then one sweep per interval; each tick is delivered through an injected sender that defaults to the factory's own `sendMotherMessage`, so a tick lands in the clone's inbox as an ordinary `[MOTHER → CLONE]` relay message, and a per-tool delivery failure is swallowed so one broken inbox never stops the sweep. The plugin layer contributes the model-facing system-prompt section, starts the scheduler only when `intervalMinutes` is greater than zero, and returns a disposer that stops the timer when the composition shuts down.

## Model Experience

The model sees a standing-cadence section in its system prompt: when a tool's inbox carries a scheduled mutation tick, the model treats it as the standing cadence — read any pending steering and continue the mutation rounds. The tick message itself is deliberately calm: it opens with `SCHEDULED MUTATION TICK for <name>`, states that nothing is wrong and this is the scheduled cadence rather than an alert, and ends with the instruction to run the next checkpoint rounds. To the clone a tick is indistinguishable from the mother writing to it in person, which is the point: the same relay rules, the same inbox drain, the same motherMessages heartbeat in the next mutation checkpoint report.

## Known Limitations and Deferred Work

The scheduler is interval-based, not time-of-day based: there are no cron expressions, RFC 5545 recurrences, or "every night at 02:00" schedules — an interval of N minutes is the whole model. Ticks accumulate in a tool's inbox when the tool's loop is not alive; they are consumed in bulk at the next alive round, which is harmless (one steering read) but not a queue with priorities. The scheduler only sweeps while the plugin's host process runs — closing the composition stops the cadence. Event-driven triggers (a new issue, a CI failure, an external API change waking a specific tool) are deferred; they want a watcher layer on top of the same tick delivery.
