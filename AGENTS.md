# AGENTS.md

<sub>Last reviewed: 2026-12-08.</sub>

This file is the single source of truth for AI coding agents and human contributors working on the `@bitrix24/b24jssdk` repository. The detailed guides under `.github/contributing/` are referenced from the relevant sections below — load them only when they apply to your task.

## Project Overview

`@bitrix24/b24jssdk` is a JS/TS SDK for the Bitrix24 REST API. It is a pnpm 12 monorepo that ships:

- a framework-agnostic core SDK (`packages/jssdk`, published as `@bitrix24/b24jssdk`, shipping ESM, CommonJS, and UMD; ESM is the recommended entry point),
- a thin Nuxt module wrapper (`packages/jssdk-nuxt`),
- a public docs site (`docs/`, deployed to GitHub Pages),
- manual smoke playgrounds (`playgrounds/cli`, `playgrounds/nuxt`),
- workspace-level Vitest projects under `test/` that hit a real Bitrix24 portal.

The core SDK exposes three concrete entry points over a shared abstract base — `B24Frame` (iframe apps), `B24Hook` (server-side webhooks), `B24OAuth` (local OAuth apps) — plus cross-cutting modules for HTTP, limiting, helpers, push (Pull), logging, and types.

## Project Structure

```text
packages/
├── jssdk/                          # core SDK (published)
│   ├── src/
│   │   ├── core/                   # AbstractB24, Result, SdkError
│   │   │   ├── actions/            # b24.actions.vX.<call|batch|batchByChunk|callList|fetchList>.make()
│   │   │   ├── http/               # transports + limiters
│   │   │   │   ├── limiters/       # rate / operating / adaptive delay
│   │   │   │   ├── ajax-result.ts
│   │   │   │   ├── ajax-error.ts
│   │   │   │   ├── v2.ts
│   │   │   │   └── v3.ts
│   │   │   └── tools/              # internal helpers
│   │   ├── frame/                  # B24Frame + iframe managers (auth, slider, dialog, …)
│   │   ├── hook/                   # B24Hook (server-side webhook auth)
│   │   ├── oauth/                  # B24OAuth (local OAuth apps)
│   │   ├── helper/                 # B24HelperManager, useB24Helper composable
│   │   ├── pullClient/             # WebSocket / long-poll Pull client
│   │   ├── tools/                  # public tools (Text, Type, Browser, formatters)
│   │   ├── types/                  # public types and enums
│   │   ├── logger/                 # Logger / LoggerFactory
│   │   ├── loader-b24frame.ts      # initializeB24Frame()
│   │   └── index.ts                # public surface — treat as a contract
│   ├── README-AI.md                # caller-facing API guide (being absorbed into this guide)
│   └── build.config.ts             # unbuild config (replaces __SDK_VERSION__ etc.)
├── jssdk-nuxt/                     # Nuxt module (registers runtime/plugin; build.config.ts injects __SDK_VERSION__ into meta.version)
playgrounds/
├── cli/                            # Node smoke
└── nuxt/                           # Nuxt smoke (live SDK)
docs/
└── content/docs/                   # documentation site (English only)
                                    # (fork divergences from upstream nuxt/ui: .github/contributing/docs-fork.md)
test/
├── 0_setup/                        # integration + under-load setup, env loading
├── integration/                    # *.spec.ts — 30s timeouts, real portal
├── under-load/                     # sequential, 40-min timeouts
├── some-code-from-docs/            # manually mirrored snippets from docs/ (not auto-run)
└── umd/                            # browser smoke (browser.html)
scripts/
└── b24-self-task/                  # Python automation that drives Claude Code
```

## Architecture

The core SDK is organised around one abstract base + three concrete entry points:

- [packages/jssdk/src/core/abstract-b24.ts](packages/jssdk/src/core/abstract-b24.ts) — `AbstractB24` exposes the action surface (`b24.actions.vX.<name>.make()`) and owns the v2 + v3 HTTP clients, the restriction/rate-limiter stack, the logger, and helper sub-managers. The legacy shortcuts (`callMethod`, `callBatch`, `callListMethod`, `fetchListMethod`, `callBatchByChunk`) were removed from this class in 3.0.0 (#277).
- [packages/jssdk/src/frame](packages/jssdk/src/frame) — `B24Frame`, used inside the Bitrix24 iframe. Talks to the parent window via `postMessage`, auto-refreshes auth on 401, and exposes UI managers (`auth`, `parent`, `slider`, `dialog`, `placement`, `options`). **Bootstrap only via `initializeB24Frame()`** in [packages/jssdk/src/loader-b24frame.ts](packages/jssdk/src/loader-b24frame.ts) — it deduplicates concurrent inits and parses `window.name` for the portal handshake. Do not expose an alternative constructor path.
- [packages/jssdk/src/hook](packages/jssdk/src/hook) — `B24Hook` for server-side webhook auth (`B24Hook.fromWebhookUrl(url)`). **Must only be used in server-side (Node.js / edge runtime) code.** A webhook URL contains a secret access key; shipping it in a browser bundle exposes the key to every visitor. The class emits a runtime warning when it detects a browser context — do not suppress it with `offClientSideWarning()`.
- [packages/jssdk/src/oauth](packages/jssdk/src/oauth) — `B24OAuth` for OAuth-based local apps; manages refresh-token errors.

Cross-cutting modules:

- [packages/jssdk/src/core/http](packages/jssdk/src/core/http) — `AbstractHttp` transport (axios-based) implementing `TypeHttp`, `AjaxResult` / `AjaxError`, and the limiter stack: `RateLimiter`, `OperatingLimiter`, `AdaptiveDelayer`, `ParamsFactory`. URL patterns: v2 → `/rest/<method>.json`, v3 → `/rest/v3/<method>`. `Result` and `AjaxResult` are the uniform return types — v2 paging uses `isMore()` + `getNext(b24.getHttpClient(ApiVersion.v2))`; v3 has no `getNext` and uses `actions.v3.callList.make` / `fetchList.make` instead. There is no `b24.http` field — always go through `b24.getHttpClient(version)`. Credentials in request payloads are redacted before reaching the logger via [packages/jssdk/src/core/http/redact.ts](packages/jssdk/src/core/http/redact.ts).
- [packages/jssdk/src/helper](packages/jssdk/src/helper) — `B24HelperManager` aggregates `profile`, `app`, `payment`, `license`, `currency`, and `options` sub-managers (each extending [packages/jssdk/src/helper/abstract-helper.ts](packages/jssdk/src/helper/abstract-helper.ts)). `useB24Helper()` is a closure-based composable that wires lifecycle (init/destroy) and Pull client subscription. `LicenseManager` automatically swaps in enterprise restriction params.
- [packages/jssdk/src/pullClient](packages/jssdk/src/pullClient) — Pull (push) client with WebSocket + long-polling connectors, channel manager, JSON-RPC, and protobuf decoders (the protobuf JS files are eslint-ignored — see [eslint.config.mjs](eslint.config.mjs)).
- [packages/jssdk/src/types](packages/jssdk/src/types) — public types and enums (CRM, catalog, bizproc, event, placement, pull, payloads, etc.). Prefer importing enums like `EnumCrmEntityTypeId` from the package root.
- [packages/jssdk/src/tools](packages/jssdk/src/tools) — `Text` (Luxon dates, number/format helpers, UUID v7), `Type` runtime guards, `Browser`, `useFormatters`, `pick / omit / getEnumValue`, scroll/environment utilities.
- [packages/jssdk/src/logger](packages/jssdk/src/logger) — `Logger` + `LoggerFactory.createForBrowser(name, isDev)`. `AbstractB24` defaults to `LoggerFactory.createNullLogger()`; a real logger is installed via `b24.setLogger(logger)`.
- The build-time tokens `__SDK_VERSION__` and `__SDK_USER_AGENT__` are replaced by unbuild ([packages/jssdk/build.config.ts](packages/jssdk/build.config.ts)). The Nuxt module replaces `__SDK_VERSION__` the same way for its `meta.version` ([packages/jssdk-nuxt/build.config.ts](packages/jssdk-nuxt/build.config.ts)).

The Nuxt module ([packages/jssdk-nuxt/src/module.ts](packages/jssdk-nuxt/src/module.ts)) is intentionally tiny — it only registers [packages/jssdk-nuxt/src/runtime/plugin.ts](packages/jssdk-nuxt/src/runtime/plugin.ts). Any new SDK surface that needs Nuxt auto-import / SSR handling has to be wired through that runtime plugin.

> **Keep this section current.** When you add a new cross-cutting module or change the responsibility boundary of an existing one, update this Architecture section in the same PR — the contributing guides are detailed references, but Architecture is the only top-level map agents read by default.

## Agent Skills (`skills/`)

For AI coding agents, the canonical task-focused skills live under `skills/`. Load them by topic — **do not load everything at once**, the skill descriptions are designed for selective consumption.

| Skill | When to use |
| --- | --- |
| `b24jssdk-core` | First skill to load — entry point pick (`B24Hook` / `B24Frame` / `B24OAuth`), boot/teardown, error taxonomy, `hardErrorCodes` / `softErrorCodes` / `retryOnNetworkError` tuning |
| `b24jssdk-rest` | `actions.v{2,3}.*.make()` — `call` / `batch` / `callList` / `fetchList` / `callTail` / `fetchTail` / `batchByChunk`; `AjaxResult` shape; v2/v3 routing (no v3 allowlist — the server validates) |
| `b24jssdk-filtering` | v2 prefix-keyed filter (`'>=createdTime'`) vs v3 array-of-triples (`[['fld','>=',v]]`); operators; dates via `Text.toB24Format`; `order`-stripping rule of `callList` |
| `b24jssdk-frame-ui` | iframe-only managers: slider / dialog (`selectUser/Users/CRM/Access`) / parent / placement (with `setValue`) / options / auth |
| `b24jssdk-helpers` | `useB24Helper`, `B24HelperManager`, Pull client, currency formatting, app/user options |
| `b24jssdk-recipes` | 12 end-to-end TypeScript mini-apps, type-checked in CI via `pnpm run skills:typecheck` and unit-tested via `pnpm run skills:test`. Both install this directory's own dependencies first — it is deliberately not a workspace member, so a root `pnpm install` does not provide them (see [README-DEPS.md](skills/b24jssdk-recipes/README-DEPS.md)) |
| `b24jssdk-vibecode` | When to combine the SDK with the VibeCode HTTP API (rarely — keeps them apart by default) |

Maintenance / audit docs sit alongside in `.github/contributing/maintenance.md` (weekly `docs/llms-full.txt` review playbook), `.github/contributing/report.md` (anchor-facts citing `packages/jssdk/src/...` lines), and `.github/contributing/suggested-examples.md` (prioritised gaps).

Skills under `skills/` mirror the `.github/contributing/` guides from the agent angle — when you change the underlying API, update **both** in the same PR.

## Commands

Use Node.js 22.22.3 or later on the 22.x line to build the workspace. Node.js 24.15.0+ on the 24.x line and Node.js 26.x are also supported. The root manifest pins pnpm 12.30.1. CI installs the locked dependencies with strict engine checks and prepares the workspace on Node.js 22.22.3.

Run from the repo root unless noted. All scripts go through pnpm workspaces — never `npm`/`yarn`. Use `pnpm --filter <path>` for package-scoped commands.

```bash
pnpm install
pnpm run dev:prepare                # build/stub all packages so workspaces resolve

# Core SDK
pnpm run package-jssdk:build        # esm + umd + umd-min via unbuild
pnpm run package-jssdk:typecheck
pnpm run package-jssdk:lint

# Nuxt module
pnpm run package-jssdk-nuxt:build
pnpm run package-jssdk-nuxt:typecheck

# Docs / playgrounds
pnpm run docs:dev
pnpm run playground-nuxt:dev

# Repo-wide
pnpm run lint
pnpm run lint:fix                   # run before commit
pnpm run typecheck                  # every workspace, sequential
```

### Tests

Three Vitest projects, defined in [vitest.config.ts](vitest.config.ts):

- `jsSdk:unit` — `test/integration/**/*.unit.spec.ts`, 10s timeouts, **no portal required**. Runs in CI.
- `jsSdk:integration` — `test/integration/**/*.spec.ts` (excluding `*.unit.spec.ts`), 30s timeouts, hits a real portal.
- `jsSdk:underLoad` — `test/under-load/**.spec.ts`, sequential, 40-min timeouts.

`jsSdk:integration` and `jsSdk:underLoad` load `.env.test` (gitignored). Copy `.env.test-example` and set `B24_HOOK` to a real webhook URL — the underlying client constructor in [test/0_setup/setup-integration-jssdk.ts](test/0_setup/setup-integration-jssdk.ts) throws without it. **The environment outranks the file**: `dotenv` never overwrites a variable that is already set, so a `B24_HOOK` exported in your shell or inherited from a container wins over `.env.test`. That is deliberate — it keeps `B24_HOOK=… pnpm vitest` working — and since #506 the run prints one warning naming both hosts when the two disagree, instead of discarding the file in silence. In tests, reach this client through `setupB24Tests()` from [test/0_setup/hooks-integration-jssdk.ts](test/0_setup/hooks-integration-jssdk.ts) — see [`.github/contributing/testing.md`](.github/contributing/testing.md) for the canonical pattern.

**Webhook scopes.** The webhook needs at minimum `crm`, `tasks`, `user`, `im`, and `main`. The `im` scope is required by the issue-23 regression spec (`im.chat.get` inside a batch); `main` is a non-obvious scope (not exposed in the standard webhook scope picker) required by the v3 batch-ref spec that calls `main.eventlog.list`. Add it manually.

```bash
pnpm run package-jssdk:test:run-unit              # one-shot, unit project (no portal — also runs in CI)
pnpm run pull:test-codec                          # unit subset: the two Pull protobuf codecs agree, and the switch selects them

pnpm run package-jssdk:test                       # watch, integration project
pnpm run package-jssdk:test:run                   # one-shot, integration project
pnpm run package-jssdk:test-integration-core      # filter by name "core"
pnpm run package-jssdk:test-integration-js-docs   # filter by name "js-docs"

# Under-load runners (each targets one named scenario — see package.json for the full list)
pnpm run package-jssdk:test:run-underLoad-v3-call
pnpm run package-jssdk:test:run-underLoad-v3-batch
pnpm run package-jssdk:test:run-underLoad-v2-call-with-operating

# Single test by name from the root:
pnpm vitest run --project jsSdk:integration -t "<test name>"
pnpm vitest run --project jsSdk:unit -t "<test name>"
```

**Tests hit real Bitrix24 REST endpoints — never mock responses.** They validate API contracts, so a passing mocked test would defeat the suite's purpose.

**`*.unit.spec.ts` files inside `test/integration/`.** A small number of regression specs (`batch-null-result.unit.spec.ts`, `http-logger-redaction.unit.spec.ts`, `retry-client-error.unit.spec.ts`) exercise pure-logic invariants that have nothing to verify against a live portal. They belong to the `jsSdk:unit` project, mock the axios client / construct SDK primitives in isolation, and run without `.env.test` / `B24_HOOK`. Use this naming when the test is about the **SDK's internal behaviour**, not about the REST contract.

**CI runs `jsSdk:unit` automatically** (`pnpm run package-jssdk:test:run-unit`) — no portal needed. `jsSdk:integration` and `jsSdk:underLoad` are your local-only responsibility — make sure the relevant test filter is green against a real portal before pushing.

A nightly **[`smoke-retry.yml`](.github/workflows/smoke-retry.yml)** workflow runs the `playgrounds/cli` retry-policy smoke scenarios against a live portal. It reuses the existing `NUXT_BITRIX24_TEST_WEBHOOK_URL` **repository secret** (a webhook URL), mapping it onto the `B24_HOOK` env var the CLI reads — so no new secret is needed; it skips with a warning when that secret is absent and never runs on pull requests. It fails (non-zero exit) on a definitive PR #45 regression. See [playgrounds/cli/README.md](playgrounds/cli/README.md#running-in-ci-nightly).

### Releasing

Cutting a release (bump → changelog → tag → publish) is documented in **[RELEASING.md](RELEASING.md)**. In brief: `pnpm run release:bump <version>` sets all three `package.json` files in lockstep (+ refreshes the lockfile), and publishing a GitHub Release on the `v<version>` tag triggers two sibling workflows — [`npm-publish-js-sdk.yml`](.github/workflows/npm-publish-js-sdk.yml) (`@bitrix24/b24jssdk`) and [`npm-publish-js-sdk-nuxt.yml`](.github/workflows/npm-publish-js-sdk-nuxt.yml) (`@bitrix24/b24jssdk-nuxt`) — each running CI then publishing its package. Publishing uses npm OIDC trusted publishing — there is no `NPM_TOKEN` to manage. The two files exist because each package's npm Trusted Publisher entry is keyed to one exact workflow filename; see RELEASING.md for the consolidation path.

## Key Conventions

- **Conventional Commits**: the commit subject IS the changelog entry — release-please assembles `CHANGELOG.md` from the subjects merged since the last tag (#347). Use a type mapped in `changelog-sections` ([release-please-config.json](release-please-config.json)): `feat`, `fix`, `perf`, `revert`, `security`, `deps`, `refactor`, `build`, `docs`, `test`, `ci`, `chore`, `style`. That list **replaces** the preset's rather than extending it, so an unmapped type is invisible in the changelog — the ad-hoc `platform:` / `dx:` / `http:` subjects this repo has used are not mapped. Only `feat` and a breaking marker raise the version above a patch; force one with a `Release-As: 2.1.0` footer. Write the subject so a reader of the release notes understands the change without opening the diff. The hand-written `## [Unreleased]` block in [CHANGELOG.md](CHANGELOG.md) is being retired on the first release PR — see the handover note in [RELEASING.md](RELEASING.md); do not add to it.
- **No default exports**: every export is named so consumers stay tree-shakeable (`sideEffects: false`).
- **TypeScript strict**: `tsc` for the core SDK; `vue-tsc` for the Nuxt / docs / playground projects.
- **Public contract**: exports from [packages/jssdk/src/index.ts](packages/jssdk/src/index.ts) are a public API. Any breaking change needs a deprecation cycle, not a silent rename — and a deprecation needs a replacement that costs the caller nothing, or it is a breaking change with a friendlier tag on it ([`deprecations.md`](.github/contributing/deprecations.md)).
- **Cross-package awareness**: when you change the core SDK API, check whether [packages/jssdk-nuxt/src/runtime/plugin.ts](packages/jssdk-nuxt/src/runtime/plugin.ts) needs an update.
- **Code formatting**: `@nuxt/eslint-config` (flat) with stylistic overrides — 2-space indent, no trailing commas, 1tbs braces. `.editorconfig` enforces LF + 2 spaces. The protobuf JS files in `packages/jssdk/src/pullClient` are eslint-ignored intentionally.
- **Build tokens**: `__SDK_VERSION__` and `__SDK_USER_AGENT__` are replaced at build time by [packages/jssdk/build.config.ts](packages/jssdk/build.config.ts); the Nuxt module's `meta.version` uses the same `__SDK_VERSION__` token via [packages/jssdk-nuxt/build.config.ts](packages/jssdk-nuxt/build.config.ts). Do not hard-code versions.
- **Pinned Actions**: third-party GitHub Actions in `.github/workflows/` are pinned to a full commit SHA with a `# vX.Y.Z` comment — a moved or compromised mutable tag on a publish-privileged action is a supply-chain risk (#152). Dependabot (weekly, grouped) bumps the SHAs; don't introduce `@vN` tag refs in new steps.
- **Local ESLint rules**: a convention that matters is enforced by a rule, not by remembering it in review. When a mistake is mechanical, repeats across files, and a reviewer would have to catch it by eye every time, write one — `eslint-rules/` holds them, and the two below are the worked examples to copy. A rule ships in four parts: (1) the rule module in `eslint-rules/<name>.js`, with a `@fileoverview` stating what it catches, **what it deliberately does not catch**, and why the vocabulary/scope is drawn where it is; (2) wiring in [eslint.config.mjs](eslint.config.mjs) — import it, add it to the `local` plugin's `rules`, and set its severity in the `files`-scoped block at the end; (3) a lock spec in `test/integration/core/<name>.unit.spec.ts` that runs the **real** rule module through ESLint's `Linter` over must-fire and must-stay-silent snippets, one case per arm, and asserts the rule is actually wired in `eslint.config.mjs` — so a narrowed matcher or an unwired rule reddens CI, not just a broken build; (4) a bullet here saying what the convention is, so the rule explains a decision rather than appearing as an unexplained obstacle. Prefer syntax-only rules: type-aware linting is not enabled, and both existing rules work purely on the AST. Add a `fix` only when it is mechanical and idempotent. Document the escape hatch in the rule's own message (`// eslint-disable-next-line local/<name>` with a reason), because a rule with no stated exit is one people work around silently.
- **Reporting a vulnerability**: privately, through [SECURITY.md](SECURITY.md) — never a public issue. That file also records what the SDK already defends against and, more usefully when triaging, the residual risks it accepts: the redaction walk stops two object levels down, the query-string pass does not match a bracketed key, and `SdkError` descriptions are not redacted at all.
- **No secrets in logs**: anywhere in the SDK source (`packages/jssdk/src/**`) and the Nuxt module (`packages/jssdk-nuxt/src/**`), never pass a URL- or credential-shaped variable into a logger context object — log the bare REST method name (not the formatted URL) and let `redactSensitiveParams()` handle params. The custom `local/no-credential-in-logger` ESLint rule ([eslint-rules/no-credential-in-logger.js](eslint-rules/no-credential-in-logger.js)) enforces this against the #39/#40 webhook-secret-leak class across both packages; it offers an **opt-in IDE suggestion** that removes the offending entry (removal only — never a guessed replacement — and never applied by `--fix`, unlike the auto-fixing rule below, because a wrong autofix on a security rule is worse than none). Use `// eslint-disable-next-line local/no-credential-in-logger` with a reason for a genuine exception (#42, #226, #262, #308).
- **Logger calls are fire-and-forget**: every logging method returns a promise, and the SDK calls them as bare statements. An unawaited rejection is an unhandled rejection, which terminates the Node process by default — so a failing log sink would take the operation with it. End every such callsite with `.catch(() => {})`; the custom `local/require-catch-on-logger-call` ESLint rule ([eslint-rules/require-catch-on-logger-call.js](eslint-rules/require-catch-on-logger-call.js)) enforces it across both packages and auto-fixes with `--fix`. A call that is awaited, returned, or assigned is left alone — there the promise has an owner (#346).
- **English only** in code, comments, and documentation pages.

## SDK Source (`packages/jssdk/src/` and `test/`)

The references and code conventions below apply specifically when working on files under `packages/jssdk/src/` or `test/`. They do not apply to `docs/`, `playgrounds/`, or the Nuxt module.

### References

Load these based on your task. **Do not load all files at once** — only load what's relevant.

| File | Topics |
| --- | --- |
| **[.github/contributing/package-structure.md](.github/contributing/package-structure.md)** | File layout in `packages/jssdk/src/`, AbstractB24-derived classes, managers, public-export rules |
| **[.github/contributing/transports-and-results.md](.github/contributing/transports-and-results.md)** | `AbstractHttp` v2 / v3 transports, `Result` / `AjaxResult` / `AjaxError` / `SdkError`, the limiter stack, `ParamsFactory` presets, paging, batch semantics, log redaction |
| **[.github/contributing/deprecations.md](.github/contributing/deprecations.md)** | Whether a public member should be deprecated at all: the replacement test, its three failure modes, judging per member rather than per batch, and what to record when the answer is "keep it" |
| **[.github/contributing/docs-csp.md](.github/contributing/docs-csp.md)** | The documentation site's Content Security Policy: why it is a `<meta>` tag, which relaxations are load-bearing, and how to verify a change in a real browser (`scripts/check-docs-csp.mjs`) |
| **[.github/contributing/testing.md](.github/contributing/testing.md)** | Vitest projects (integration + under-load), `.env.test`, `setupB24Tests()`, naming filters, no-mock policy + `*.unit.spec.ts` exception |
| **[.github/contributing/documentation.md](.github/contributing/documentation.md)** | `docs/content/docs/` Markdown structure, frontmatter (`links`, `category`, `restApiVersion`), MDC blocks (`::warning`, `::caution`, `::rest-api-version-only`), examples |
| **[.github/contributing/reproducing-user-reports.md](.github/contributing/reproducing-user-reports.md)** | Turning a user report into a runnable REST chain via the nuxt playground `IssueReproHarness.vue`, running it in the app OAuth context, reading the request/response transcript, and deciding SDK-bug vs caller-context vs platform |
| **[.github/contributing/pull-protobuf.md](.github/contributing/pull-protobuf.md)** | The Pull wire format: the restored [`pull.proto`](.github/contributing/pull.proto), the vendored protobuf.js and what it costs, the `protobufCodec` switch between it and the hand-written codec, and what has to be true before the vendored copy can be deleted |
| **[.github/contributing/telegram-release-post.md](.github/contributing/telegram-release-post.md)** | Drafting the Russian Telegram release announcement for the community: single paste-ready block, structure, verified + compiling code examples, soft breaking-change framing, tone/safety rules, the base64 docs cipher |

### Code Conventions

| Convention | Description |
| --- | --- |
| Named exports only | No `export default` in `src/`; keeps the package tree-shakeable |
| Type imports | Always separate: `import type { X } from '…'` |
| Public surface | Every type / symbol meant for callers must re-export from [packages/jssdk/src/index.ts](packages/jssdk/src/index.ts) |
| Action surface | Reach REST through `b24.actions.vX.<name>.make({ method, params, requestId })`. The top-level shortcuts (`b24.callMethod`, `callBatch`, `callListMethod`, `fetchListMethod`, `callBatchByChunk`) were removed in 3.0.0 — they do not exist |
| Result types | All transport methods return `Result` or `AjaxResult` — never raw axios responses |
| Paging | v2: `result.isMore()` + `result.getNext(b24.getHttpClient(ApiVersion.v2))`. v3: use `b24.actions.v3.callList.make(...)` / `fetchList.make(...)` (v3 has no `getNext`) |
| Errors | Throw `SdkError({ code, description, status })` for SDK-level invariants; HTTP errors are `AjaxError` and surface via `Result.getErrors()` |
| Logger | New modules hold a `LoggerInterface`, default to `LoggerFactory.createNullLogger()`, and accept a real logger through `setLogger(logger)` — not via the constructor. Suppression of warnings (e.g. `offClientSideWarning()`) is for testing only — never call it in production code |
| Limiters | New transport code paths must respect the limiter stack (`RateLimiter`, `OperatingLimiter`, `AdaptiveDelayer`) — do not bypass it. HTTP 4xx is automatically classified as non-retryable; `hardErrorCodes` is for HTTP 2xx domain-level error codes the SDK doesn't recognise as terminal |
| Enterprise | Treat the enterprise restriction params from `LicenseManager` as load-time switches; do not duplicate them |
| Build tokens | Use `__SDK_VERSION__` / `__SDK_USER_AGENT__` placeholders, never literal version strings |
| Deprecation | **First decide whether to deprecate at all** — does a replacement exist that costs the caller nothing? See [`deprecations.md`](.github/contributing/deprecations.md). Then: JSDoc `@deprecated`, `@removed X.Y.Z` and (if useful) `@memo` tags, and a runtime warning via `LoggerFactory.forcedLog(this._logger, 'warning', { … })`. See `abstract-b24.ts` for the canonical pattern |
| Pull protobuf | The auto-generated protobuf JS is intentionally eslint-ignored — do not "clean it up" |

## Workflows

### Adding a New Surface (manager, action, transport, helper, type module)

Copy this checklist and track progress:

```text
Surface: [name]
Progress:
- [ ] 1. Decide the entry point that owns it (B24Frame, B24Hook, B24OAuth, or shared in core)
- [ ] 2. Implement under packages/jssdk/src/<area>/  (named exports only)
- [ ] 3. Add / extend types under packages/jssdk/src/types/
- [ ] 4. Re-export from packages/jssdk/src/index.ts if part of the public contract
- [ ] 5. If transport-related: respect RateLimiter / OperatingLimiter / AdaptiveDelayer
- [ ] 6. Add integration test under test/integration/<area>/  (real portal, no mocks)
- [ ] 7. Add or update the matching docs page under docs/content/docs/
- [ ] 8. If the public API changed: check packages/jssdk-nuxt/src/runtime/plugin.ts
- [ ] 9. Run pnpm run lint:fix
- [ ] 10. Run pnpm run typecheck
- [ ] 11. Run the relevant test filter (e.g. pnpm run package-jssdk:test-integration-core)
```

### Adding a REST Method to an Existing Action

The lightweight path for the most common change — calling a new REST method from caller code or wrapping it in a tiny helper. The full New Surface workflow above is overkill here.

```text
Method: [rest.method.name]
Progress:
- [ ] 1. Determine v2 or v3 (default v3 if available; v2 logs a deprecation warning when v3 exists)
- [ ] 2. Call b24.actions.vX.call.make({ method, params, requestId }) from your code, or add a typed helper if used in 3+ places
- [ ] 3. Add an integration test under test/integration/<area>/ tagged @apiVx (real portal, no mocks)
- [ ] 4. Update the matching docs page under docs/content/docs/ — parameter table, signature block, examples
- [ ] 5. Run pnpm run lint:fix and pnpm run typecheck
- [ ] 6. Run the relevant test filter locally
```

**Switch to the New Surface workflow** if step 2 grows beyond a single typed helper — i.e. the change introduces a new public type, a new manager class, or a new re-export from `packages/jssdk/src/index.ts`. At that point you owe the full lifecycle (types, Nuxt-module check, README-AI sync).

## PR Review Checklist

When reviewing PRs that touch `packages/jssdk/src/` or `test/`, verify:

```text
PR Review:
- [ ] Follows the file layout in .github/contributing/package-structure.md
- [ ] No default exports introduced
- [ ] Transport changes respect the limiter stack and return Result / AjaxResult
- [ ] Errors use SdkError ({ code, description, status }) / AjaxError — no bare throws or string-form SdkError
- [ ] Public API changes are re-exported from src/index.ts
- [ ] Public API changes have a deprecation cycle (no silent renames): JSDoc @deprecated + @removed tag + LoggerFactory.forcedLog warning
- [ ] **Adding `@deprecated`? Name the replacement for each member, one at a time.** Write the line of code the caller replaces it with. Cannot write that line, or it only works under one protocol version, or it is `@experimental`? Then this is a breaking change wearing a deprecation tag — see [`deprecations.md`](.github/contributing/deprecations.md). Judge per member: a shared trait is a reason to review a group together, never to decide it together
- [ ] Frame changes bootstrap only through initializeB24Frame() (no alternative constructor paths)
- [ ] Helper sub-managers extend AbstractHelper and follow the constructor(b24: TypeB24) + setLogger() shape
- [ ] B24Hook usage is server-side only; no logs of raw request URLs (which contain webhook secrets in the path)
- [ ] Integration tests added / updated and hit a real portal (no response mocks, except *.unit.spec.ts for pure-logic invariants)
- [ ] Matching docs page under docs/content/docs/ updated in the same PR
- [ ] If the change alters a pattern documented in .github/contributing/, the relevant guide is updated in the same PR
- [ ] Conventional commit message
- [ ] All local checks pass (lint, typecheck, relevant test filter)
```

## How much review a change is worth

Review is not free, and applying the heaviest form to everything has a specific
failure mode: the same configuration files get rewritten across dozens of
iterations, each one defensible, and the result is a codebase nobody can hold in
their head. It is worth naming because it looks like diligence the whole way
down.

**Convene the full panel** — five reviewers plus `/code-review` — for a change
that alters:

- runtime behaviour of `packages/jssdk/src/`;
- the public API surface, including a deprecation decision (see
  [`deprecations.md`](.github/contributing/deprecations.md));
- how the SDK talks to a portal — transports, limiters, auth, batching;
- anything with a security dimension.

**`/code-review` alone is enough** for documentation, contributing guides,
configuration, styling, and dependency bumps. If it turns up something with a
behavioural edge, escalate then — that is cheaper than convening six reviewers
for a page of prose.

The panel earns its keep on the first list. Two examples from one session: a
Content Security Policy that covered only the tail of every page, and a
verification tool whose headline feature validated conclusions it could not
actually reach. Neither is visible by reading a diff. But both were **behaviour**
— and a documentation-only PR reviewed by six agents in the same session produced
findings about wording.

### Signs the process is generating work rather than catching problems

Check these before adding to the repository, not after:

- **A new script in `scripts/`.** Eleven checks already exist over five shared
  modules; see #418. Ask whether an existing one should grow instead, and report
  through [`_reporter.mjs`](scripts/_reporter.mjs) if it is genuinely new.
- **A new `tsconfig.json` or another `typecheck` pass.** #419 measured what
  every existing pass uniquely catches — by injection, not by reading configs —
  and the table is in
  [testing.md](.github/contributing/testing.md#what-type-checks-what). Read it
  before adding one, and add a row to it if you do. Each pass is defensible
  alone; that is exactly why the total needs watching. For a config, check first
  whether it should extend [`tsconfig.base.json`](tsconfig.base.json) rather
  than restate a strict-flag set: `strict: true` implies neither
  `noUnusedLocals` nor `noImplicitReturns` nor
  `noPropertyAccessFromIndexSignature`, and both hand-copied subsets in this
  repository had silently drifted by the time #396 dealt with them — one now
  extends the base, and the one that ships standalone and cannot is a copy
  pinned by a test.
- **A JSDoc block longer than the function it documents.** The longest in the SDK
  is 55 lines. If the reasoning is that long it belongs in
  `.github/contributing/`, with a pointer from the code — see #420 for the
  shape that works.
- **Code written for a use case that does not exist yet.** `aggregate.ts` is the
  standing example: written from a published reference and named as the
  successor to a method it could not replace. Its contract has since been
  measured — against a module written for the purpose, because no shipped module
  publishes an `*.aggregate` method — which fixed the first half and left the
  second exactly where it was.

Test coverage is not a target and is not a CI threshold. Tests exist to pin
behaviour that would otherwise regress silently; a test that only restates the
implementation is a liability, because it has to be edited every time the
implementation legitimately changes.

## Documentation Upkeep

After any code change that alters a public API (signatures, accepted parameters, return shapes, runtime behaviour, error codes, or warnings emitted), update the matching Markdown page under `docs/content/docs/`. The docs site is the public source of truth — out-of-date docs are treated as a bug equal to a broken test.

- Find the page that documents the changed surface (e.g. `2.call-list-rest-api-ver2.md` for `CallListV2`, `2.fetch-list-rest-api-ver3.md` for `FetchListV3`). Each page links to its source file in the front-matter `links:` section — use that to confirm the mapping.
- All documentation prose, parameter tables, code samples, and notes must be written in **English**.
- Sync these sections in particular: the parameter table (types and descriptions), the **Method Signature** block, the **Limitations** / **Key Concepts** notes, and any runnable example that uses the changed surface.
- If the change introduces a new `warning`/`error` log message or a new `SdkError` code, mention it in the relevant section (Limitations, Error Handling, or Key Concepts) so users can recognise it.
- Documentation updates belong in the same commit/PR as the code change. Use a `docs:` commit only when the change is documentation-only.

### REST page skeleton (action / tools categories)

Pages with `category: actions` or `category: tools` follow a fixed section order. The lint script `pnpm run docs:lint-pages` enforces this. **Required, in order:**

1. `## Overview`
2. `## Method Signature`
3. `## Examples`
4. `## Alternatives and Recommendations`

`## Error Handling` is recommended (warned if missing) and conventionally placed between `## Method Signature` and `## Examples`. `## Key Concepts`, `## Limitations`, and `## Performance Optimization` are optional but, when present, conventionally appear before `## Examples`.

Cookbook recipes under `docs/content/docs/99.examples/` follow a separate, lighter skeleton and are not skeleton-linted. **Required** sections, in order: `## Goal`, `## Stack & Prerequisites`, `## Full Example`, `## Run It`, `## How It Works`, `## See also`. **Optional**: `## Limitations` (drop it only if the recipe has no known sharp edges).

### `audited:` frontmatter

Every action / tools page should carry an `audited: YYYY-MM-DD` field stating the date its content was verified against the linked source. `pnpm run docs:lint-pages` extracts every `https://github.com/bitrix24/b24jssdk/blob/main/<path>` from the page's `links:` array, runs `git log -1 --format=%cI -- <path>`, and warns if any source's last commit is newer than `audited`. Only non-Markdown sources drive this check — `.md` / `.mdx` link targets (skills, `AGENTS.md`, `CHANGELOG.md`) are parallel docs, not the API source of truth, so editing them never ages a page's audit (a one-line skill edit shouldn't staleify every page that cites it). When you sync a page after a code change, bump `audited` to today's date in the same commit. Use `pnpm run docs:lint-pages:strict` in CI gates that should fail on stale pages.

**In a shallow clone the check does not run at all** (#524). `git log -1 -- <path>` has no honest answer for a file that was not touched inside the downloaded commits, and returns the date of the truncation boundary instead — which both invents stale pages and hides real ones. Rather than report that, the lint skips freshness, says so on its own line, and the summary reads `audit freshness NOT CHECKED (partial git history)` instead of a page count. It does **not** fail the run, including under `--strict`: the only people a shallow checkout can reach are those who cannot fix it by changing the code. Run `git fetch --unshallow` to get the check back. On a full clone the summary names what was compared — `49 of 52 page(s) with audited: compared against git` — so neither outcome can be mistaken for the other.

`pnpm run docs:lint-links` is the companion check — validates every internal `](/docs/...)` and frontmatter `to: /docs/...` against the actual file tree, and validates `#fragment` parts against actual page headings (slugified the way Nuxt Content does at runtime, including the `-1` / `-2` suffixes github-slugger emits on duplicate headings).

Directory walking (`scripts/_docs-utils.mjs` → `walkFiles`) is shared for one reason: the symlink guard. A directory symlink pointing at an ancestor makes a naive walk recurse forever, which **hangs** CI rather than failing it, and a hung job is diagnosed much later than a red one. Three scripts had written their own walk and two of them lacked that guard (#418). Pass `skipDirs: ['node_modules']` when walking `skills/` — `skills/b24jssdk-recipes` is its own npm package (#65), so its dependencies sit inside the tree. `walkMarkdownFiles` remains as the default-extension shorthand. Nothing in the repository has a symlink cycle, so the guard has no natural regression test — `scripts/__tests__/docs-utils-walk.test.mjs` builds one.

Frontmatter parsing (`scripts/_docs-utils.mjs` → `parseFrontmatter`) is a thin wrapper around `js-yaml` (root `devDependency`), which replaced a hand-rolled mini-parser. The wrapper still owns the boundary concerns: BOM strip, CRLF→LF, a `__proto__`/`constructor`/`prototype` guard, and `Object.create(null)` return. Two deliberate choices keep behaviour identical to the old parser: `yaml.load` runs with `JSON_SCHEMA` so `audited: YYYY-MM-DD` stays a string (the default schema's YAML timestamp type coerces it to a JS `Date`, breaking the `audited + 'T…'` concat); and each `links:` array item (an object under `js-yaml`) is re-serialised to the legacy `label: …\nto: …` multi-line-string form the link extractors consume.

## Git Workflow

- Branch from `main` before code changes. Naming: `ai/<description>` (lowercase, hyphens) — e.g. `ai/add-auth-helper`, `ai/fix-validation`. Branches created automatically by Claude Code on the web carry a `claude/<description>` prefix instead — both prefixes are acceptable.
- No branch needed for search / read / exploration.
- Before commit: `pnpm run lint:fix` and `pnpm run typecheck` must both pass.
- Keep commit messages clear and Conventional-Commits compliant.

## Before Submitting

- [ ] `pnpm run lint:fix` clean
- [ ] `pnpm run typecheck` passes
- [ ] Relevant Vitest project run is green against a real portal (CI does not run tests)
- [ ] Documentation updated in the same PR if the public surface changed
- [ ] If a pattern documented in `.github/contributing/*.md` changed, the matching guide is updated in the same PR
- [ ] If you touched `AGENTS.md` or any guide under `.github/contributing/`, refresh the `Last reviewed` stamp at the top to today's date
- [ ] Commit messages follow Conventional Commits

Multiple commits are fine — PRs are squash-merged, so no need to rebase or force-push.

## Resources

> **Conflict resolution.** This `AGENTS.md` is the canonical agent-facing guide. The four guides under `.github/contributing/` are authoritative for their respective scopes. [packages/jssdk/README-AI.md](packages/jssdk/README-AI.md) is the current caller-facing API guide and is being progressively absorbed into this guide and the contributing files — when its content disagrees with this guide, this guide wins.

- [packages/jssdk/README-AI.md](packages/jssdk/README-AI.md) — current caller-facing API guide (transitional)
- [Bitrix24 REST API docs](https://apidocs.bitrix24.com/)
- [Repository on GitHub](https://github.com/bitrix24/b24jssdk)
