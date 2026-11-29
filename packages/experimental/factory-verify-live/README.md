---
description: "The factory's live verification: real HTTP probes of a clone's running preview on its reserved port, with green probes committed as evidence in the application's checkout."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-factory-verify-live

English | [中文](README.zh.md)

## Summary

This package upgrades what "green" means. `factory_verify_live` probes a spawned application's running preview for real: it reads the spawn record's reserved port, issues an HTTP request against the preview URL, and probes the `api/health` endpoint the remix convention exposes. A green surface — HTTP 200 with a non-empty body — is committed as `LIVE_VERIFICATION.json` evidence inside the application's checkout, so the catalog, the loop, and any human can later prove the application *serves*, not merely that it *compiles*. A red probe is reported as evidence too, but never committed. All mechanics are HTTP, file, and git operations; no model judgment lives in this package.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

Register the package as a plugin in the factory mother and it contributes one tool plus one static policy section. The plugin accepts one config key: `repositoryPath`, the factory checkout it serves (default the process working directory, empty refused). The plugin is inert inside a mutation clone: a clone never verifies its own preview, matching the role-gated registration of the factory and catalog packages.

`factory_verify_live` requires an `appPath` whose directory carries a spawn record, and accepts an optional `timeoutMs` probe budget (default 5000). It refuses applications without a spawn record and reports red outcomes as structured results: an unanswered preview, an HTTP error status, or an empty body each produce a specific red reason. Only a green probe writes evidence.

## Understand the implementation

The probe aborts on the caller's signal and the timeout budget through a composed `AbortSignal`, reads the full body to measure its byte size, and captures the content type when a response arrives. Green requires `HTTP 200` **and** a non-empty body on the main surface; the health endpoint, when present and successful, is recorded as additional evidence. A failed main probe is a red report — the application "did not answer" — and the health endpoint is not touched. Evidence recording reuses the factory package's deterministic `commitAll`, so `LIVE_VERIFICATION.json` lands with the same factory identity every milestone commit uses, and `readVerification` lets any consumer (catalog, coach, human) read back the last recorded outcome.

## Model Experience

The model sees the live-verification policy in its system prompt: call `factory_verify_live` after a milestone goes green and before publishing; green means the app serves, red means the loop must fix it; a red probe is reported, never committed; and never claim an application works without this probe passing. Rendered output reads like `GREEN: alpha serves HTTP 200 at http://127.0.0.1:41001/ in 12ms (health 200). Evidence committed at abc123 (LIVE_VERIFICATION.json).`

## Known Limitations and Deferred Work

Verification probes only the reserved localhost preview; it does not probe a deployed Cloudflare or Hostinger URL (the deploy report is the evidence there). The green contract is HTTP 200 with content — it does not yet run scripted browser checks, accessibility audits, or contract tests, which remain the rehearsal layer's job.
