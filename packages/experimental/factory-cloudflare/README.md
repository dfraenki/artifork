---
description: "The factory's native Cloudflare integration: a artifork-home-stored deployment connection, native deployments of completed applications through wrangler, and the serverless Workers remix."
kind: "package-reference"
---

# @artifork/experimental-factory-cloudflare

English | [中文](README.zh.md)

## Summary

This package turns the catalog's publish decisions into real deployments and real serverless structures. `cloudflare_connect` stores an API token and account ID in the harness home — `$ARTIFORK_HOME/factory/cloudflare-connection.json`, mode 0600, never inside any checkout — after verifying the token is active and reaches exactly that account through the Cloudflare API v4. `cloudflare_deploy` natively executes the hosting manifest `factory_publish` recorded for a completed application: it re-checks every publish precondition (spawn record, complete status, cloudflare target, clean checkout, web surface), verifies the connection, runs the install and build inside the application checkout, and uploads the built output with `wrangler pages deploy` while the credentials travel only through process environment variables. `factory_remix` restructures a completed application into a proper Cloudflare Workers project — a `worker/` directory with a `wrangler.jsonc` manifest, a typed modules-format fetch handler, the ASSETS static binding for web surfaces, and its own dev/deploy scripts — committed as one factory commit. All mechanics are file, git, HTTP, and subprocess operations; no model judgment lives in this package.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

Register the package as a plugin in the factory mother and it contributes three tools plus one static policy section. The plugin accepts two config keys: `repositoryPath`, the factory checkout it serves (default the process working directory, empty refused), and `appsDir`, the directory whose subdirectories are spawned applications (default `apps`, relative to `repositoryPath`). The plugin is inert inside a mutation clone: a clone never connects, deploys, or remixes itself, matching the role-gated registration of the factory and catalog packages. The connection document lives outside every checkout, so publishing, committing, and spawning can never carry the token into a repository.

`cloudflare_connect` requires an `apiToken` and an `accountId`, verifies both against the API (token active, account reachable), and stores the trimmed pair in the harness home. `cloudflare_deploy` requires an `appPath` whose application was published to the `cloudflare` target; it refuses anything else and reports the Pages project and preview URL when wrangler prints one. `factory_remix` requires an `appPath` whose application is complete; it refuses dirty or unfinished applications and commits the generated worker project with the deterministic factory identity.

## Understand the implementation

The connection is plain JSON in the harness home, resolved by `resolveArtiforkHome` (`$ARTIFORK_HOME` then `~/.artifork`), written atomically with owner-only permissions, and never echoed by any tool output. Verification walks the API v4 envelope contract: `success: false` fails with the API's own error codes, an inactive token fails before the account lookup, and the account lookup must return the exact configured ID. The deploy pipeline reuses the catalog's own derivations — `deriveStatus`, `detectSurface`, and the committed `PUBLISH_RECORD.json` — so a deployment and the catalog can never disagree about an application's state. The `wrangler` invocation inherits the process environment plus `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, so the token never appears in argv, files, or logs. The remix generates a standalone worker project: `wrangler.jsonc` with a sanitized project name, `index.ts` with an `ExportedHandler<Env>` whose `/api/health` route answers JSON and whose fallback serves the ASSETS binding (or a JSON 404 for headless applications), a private package manifest with `wrangler dev` and `wrangler deploy` scripts, a strict standalone tsconfig, and a short README.

## Model Experience

The model sees the Cloudflare policy in its system prompt: ask the human for a token and account ID, store them with `cloudflare_connect`, then run `cloudflare_deploy` for a real deployment or `factory_remix` for the serverless structure, never echo or commit the token, and never claim a deployment happened without `cloudflare_deploy` reporting its URL. Confirmations name the verified account, the stored connection path, the Pages project, the preview URL, or the remixed worker directory and its commit. The token appears nowhere in any rendered output.

## Known Limitations and Deferred Work

The deploy pipeline builds with the catalog's recorded commands (`pnpm install --frozen-lockfile` and the web bundle build), so it requires a working pnpm and network access in the factory environment. Headless applications do not deploy natively; the catalog's hostinger manifest remains the path for them. The remix is a one-shot restructure: it does not port application code into the worker entry beyond the assets binding and health route, and it does not configure custom domains, routes, or D1/KV bindings.
