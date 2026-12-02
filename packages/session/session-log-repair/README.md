---
description: "The explicit salvage repair for corrupted uncompressed JSONL session logs: scan, back up, truncate to the recoverable prefix, and report exactly what was kept and dropped."
kind: "package-reference"
---

# @artifork/session-log-repair

English | [中文](README.zh.md)

## Summary

`artifork-session-log-repair` turns a session log the JSONL backend refuses to open into a deliberate, auditable decision. The backend recovers torn tails by itself, but damage its recoverable scan cannot absorb — an unparsable record before a `turn/end`, or a record failing structural admission — surfaces as `SessionPersistenceCorruptionError` with no way past it. This package reuses the backend's own scanner to find the committed contiguous prefix, backs the original file up, truncates the log to that prefix, and reports the kept bytes, the dropped bytes, and the retained event count. Foreign-format headers are refused untouched: a future or historical generation must migrate, never truncate.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

This package is a synchronous utility over one log file, not a Cordis plugin: call it from maintenance tooling, a CLI, or a recovery workflow after the backend has refused a session.

### When to choose it

Choose it when a stored session fails to open with `SessionPersistenceCorruptionError` and the artifact is worth continuing rather than abandoning. The retained prefix is by construction a log the harness reads back, because the cut is the backend scanner's own committed-byte offset.

### Minimal usage

```ts
import { repairSessionLog } from '@artifork/session-log-repair'

const report = repairSessionLog('/path/to/generation-log.v4.jsonl')
// { status: 'repaired', keptBytes, droppedBytes, events, backupPath }
```

| Field | Default | Meaning |
|---|---|---|
| `backup` | `true` | Copy the original to a sibling `<path>.bak` before truncating; existing backups are numbered, never overwritten |

A `status` of `clean` means the file scanned whole and nothing was written. `refused` means the file was left byte-for-byte untouched, with a `reason` explaining why: a zstd artifact (repair it after regenerating or migrating), an unreadable header, or a foreign format version that belongs to the migration path, not the salvage path.

<a id="understand-the-implementation"></a>
## Understand the implementation

### Design concept

One read, at most one write. The scanner is constructed from the header line alone; the event rows are then streamed through it in recoverable mode, which commits only records that parse, decode, and validate in the log's format. Whatever the scan ends on — a torn tail, an unparsable line, or damage that would refuse on open — the scanner's checkpoint supplies the salvage cut: the byte offset of the last committed record. A verification rescan of the cut prefix guards the write; if that ever failed, the repair falls back to the header only, so the result is always openable. The backup copy is made before the truncation, and no repair is written without it unless the caller opts out.

### Source map

- `src/index.ts` — `repairSessionLog`, the report types, and the salvage scan.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Uncompressed `.jsonl` artifacts only. Zstd-compressed logs are refused in place; regenerate or migrate the artifact first.
- The salvage cut is conservative by design: damage anywhere in the log drops every record after it, even records that would themselves scan cleanly. Recovering past mid-log damage into a shorter, non-contiguous log would trade safety for bytes and is deliberately out of scope.
- Per-event salvage (repair by rewriting a repaired stream rather than truncating) is deferred until a deployment demonstrates the need.
