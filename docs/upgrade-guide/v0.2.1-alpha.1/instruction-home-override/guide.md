---
kind: upgrade-guide
description: "The `agent-instructions` row no longer accepts `artiforkHome`; instruction loading always resolves the harness home from `$ARTIFORK_HOME` or `~/.artifork`."
---

# Instruction loading resolves one harness home

English | [中文](guide.zh.md)

## Change

`@artifork/agent-instructions` removed its `artiforkHome` config field. The plugin resolves the harness home through `resolveArtiforkHome()` from `@artifork/home-paths`, like every other harness consumer: the home is `$ARTIFORK_HOME` when it is set and non-blank, otherwise `~/.artifork`, with tilde expansion.

A `cordis.yml`, profile patch, or `--patch` overlay that still sets `artiforkHome` on the `agent-instructions` row has no effect: the row keeps the stray key and the plugin ignores it, so instruction loading follows the process home. Other providers, such as `artifork-skill-filesystem` and `artifork-shell-env`, keep their own home fields; this removal covers the instruction loader only.

## Migration

1. Delete `artiforkHome` from the `agent-instructions` row in `cordis.yml`, `$ARTIFORK_HOME/cordis.patch.yml`, `$ARTIFORK_HOME/profiles/<profile>/cordis.patch.yml`, and any `--patch` overlay.
2. Where the override pointed at a non-default home, export `ARTIFORK_HOME` for the process instead, so every harness consumer reads that home.
3. Confirm with `artifork --profile <profile> --dump-config` that the `agent-instructions` row lists only its remaining fields, and that a new session's first request shows `Instructions from: $ARTIFORK_HOME/AGENTS.md` (or `~/.artifork/AGENTS.md`) when that file exists.
