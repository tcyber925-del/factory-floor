# Reverse-Engineering Analysis

> Provenance: fresh capture on 2026-12-02, evidence under docs/evidence/rea/.

This is the reverse-engineering evidence owed since Phase 0. It records a bounded re-capture of the
public Warp Factories documentation. It does not claim access to Warp source code, private assets,
or the authenticated product UI.

The original Phase 0 analyzer output was written to `/tmp` in an earlier container and did not
survive; the archived session transcript is also gone. This report is therefore a **new** capture,
not a reconstruction of the lost run. The master design's §2.1 sources remain the primary evidence
for the clone. This capture corroborates a bounded part of that evidence and records exactly what it
did and did not establish.

## Method

- **Tool.** REA 7.0.0 from the `rea-agents` npm package. A global install
  (`npm i -g rea-agents`) was denied by the container (`EACCES` writing to
  `/usr/local/lib/node_modules`), so REA was installed under `/tmp/rea` and invoked as
  `/tmp/rea/node_modules/.bin/rea`. It is not a project dependency.
- **Browser.** Chromium 156.0.8078.108 at `/usr/bin/chromium`, headless. REA's launch mode was used
  for the page captures with `REA_BROWSER_NO_SANDBOX=true`; a separately launched Chromium with
  CDP on `http://127.0.0.1:9222` supplied the persistent target for the page-inspection analyzers.
- **Scope.** Four factory-related pages, not the full 102-page Factories corpus:
  `/factories/`, `/factories/factory-as-code/`, `/factories/factory-agents/`, and
  `/factories/automations/`. The selection follows the design's instruction to capture
  factory-related pages only and leaves the exact page set to the builder (§9).
- **Network.** `https://docs.warp.dev/` returned HTTP 200 from this container on 2026-12-02.
- **Analyzers.** The chain named in master design §2.2 was run as follows:

| Analyzer | Ran | Evidence |
|---|---|---|
| `list-browser-targets` | yes | `docs/evidence/rea/list-browser-targets.json` |
| `capture-browser-scenario` | yes, four pages | `docs/evidence/rea/capture-overview.json`, `docs/evidence/rea/capture-factory-as-code.json`, `docs/evidence/rea/capture-factory-agents.json`, `docs/evidence/rea/capture-automations.json` |
| `inspect-web-page` | yes | `docs/evidence/rea/inspect-web-page-factories-overview-summary.json` |
| `discover-webmcp-tools` | yes | `docs/evidence/rea/discover-webmcp-tools-factories-overview.json` |
| `capture-web-screenshot` | no | Screenshots belong to W1-B; this issue forbids adding them |
| `analyze-web-bundle` | yes | `docs/evidence/rea/analyze-web-bundle-factories-overview.json` |
| `export-web-scripts` | yes | `docs/evidence/rea/export-web-scripts-factories-overview.json` |
| `analyze-javascript-application` | no | The target is a remote documentation site, not a local JavaScript/Electron application |
| `trace-web-module-imports` | yes, one script | `docs/evidence/rea/trace-web-module-imports-factories-overview-script-0.json` |
| `inspect-web-event-listeners` | yes, first anchor | `docs/evidence/rea/inspect-web-event-listeners-factories-overview-a.json` |

The intermediate exported scripts and the complete page-inspection record were kept under `/tmp` and
are not committed. The issue permits only JSON evidence, so the committed export artifact is the
manifest and the committed trace artifact is the resolver output. Their paths and hashes are recorded
inside those JSON files.

Raw DOM and accessibility payloads were not committed. They reproduce documentation copy and inline
SVG, which the repository forbids. Each `capture-*.json` file is a derived structural summary: it
keeps the capture URL, the SHA-256 of the original raw bundle, the DOM and accessibility SHA-256
values, element/heading/script/SVG/anchor counts, the anchor hrefs, and the resolved link targets.
Page text and inline markup were removed. The factory-as-code capture alone had 148 inline SVG
elements, none of which is committed. The event-listener evidence keeps the script URL, byte count,
and hash but not the script source text; the page-inspection summary and target list keep URLs and
counts but not the page title. The findings below are written in our own words from the raw capture.

## Captures

### Capture 1 — Factories overview

- **Target:** `https://docs.warp.dev/factories/`
- **Command:** `REA_BROWSER_NO_SANDBOX=true rea capture-browser-scenario /tmp/scenario-overview.json --evidence_output docs/evidence/rea/capture-overview.json`
- **Evidence:** `docs/evidence/rea/capture-overview.json`
- **Findings:** The capture observed 41 requests and 41 responses across 11 origins; 23 requests
  went to `docs.warp.dev`. Across all origins there were 23 scripts and 6 stylesheets. The other
  origins were fonts, an embedded YouTube thumbnail, Google, RudderStack analytics, and the Kapa AI
  widget. The DOM was 161,740 bytes and the accessibility tree was 29,646 bytes (698 lines). The
  page outline covers work items, the foreman and workers, stages and checkpoints, the factory
  definition, work sources, execution, and evaluation/improvement. The documentation navigation
  groups factories into overview, configuration, workers, blueprints, intake, integrations,
  webhooks, API/SDKs, harnesses, infrastructure, measurement, and support.
- **Limitations:** One controlled replay at 1280x720; the page was not authenticated. The only
  console error was a 404 for `https://proxy.kapa.ai/`, caused by the third-party Kapa widget, not
  by the documentation content. Network capture begins at navigation, so no earlier activity is
  represented.

### Capture 2 — Factory definition as code

- **Target:** `https://docs.warp.dev/factories/factory-as-code/`
- **Command:** `REA_BROWSER_NO_SANDBOX=true rea capture-browser-scenario /tmp/scenario-factory-as-code.json --evidence_output docs/evidence/rea/capture-factory-as-code.json`
- **Evidence:** `docs/evidence/rea/capture-factory-as-code.json`
- **Findings:** The capture observed 40 requests and 40 responses, a 401,509-byte DOM, and a
  165,423-byte accessibility tree (3,702 lines). The DOM had 5,931 elements and 78 `h1`–`h6`
  headings. The page describes a factory definition as a versioned YAML/Markdown tree rooted at
  `factory.yaml`; keys are case-sensitive, and blueprints refer to configured agents as workers.
  Its `factory.yaml` reference enumerates `blueprint`, `alias`, `credentialStrategy`,
  `restrictFollowupsToStarter`, `allowServiceAccountFollowups`, `automations`, `github`,
  `codeForges`, `repositories`, `benchmarkRepoSubstitutions`, `secrets`, `networkPolicy`,
  `mcpServers`, `cloudProviders`, `integrations`, compatibility fields, `scorerDefaults`,
  `selfImprovement`, and `agentDefaults`.
- **Limitations:** One viewport and no interaction with the page's text or code tabs. The large
  accessibility tree is a property of the long schema reference, not extra product evidence.

### Capture 3 — Factory workers

- **Target:** `https://docs.warp.dev/factories/factory-agents/`
- **Command:** `REA_BROWSER_NO_SANDBOX=true rea capture-browser-scenario /tmp/scenario-factory-agents.json --evidence_output docs/evidence/rea/capture-factory-agents.json`
- **Evidence:** `docs/evidence/rea/capture-factory-agents.json`
- **Findings:** The capture observed 40 requests and 40 responses, a 153,716-byte DOM, and a
  25,452-byte accessibility tree (584 lines). The outline covers the default workers, the foreman,
  the triage/planning/implementation/review responsibilities, built-in skills, and worker
  configuration and extension. The blueprint owns each stage's procedure, inputs, outputs,
  transitions, and gates; the worker definition holds guidance shared across stages.
- **Limitations:** Documentation only. No authenticated worker configuration or model selection was
  observed.

### Capture 4 — Factory automations

- **Target:** `https://docs.warp.dev/factories/automations/`
- **Command:** `REA_BROWSER_NO_SANDBOX=true rea capture-browser-scenario /tmp/scenario-automations.json --evidence_output docs/evidence/rea/capture-automations.json`
- **Evidence:** `docs/evidence/rea/capture-automations.json`
- **Findings:** The capture observed 40 requests and 40 responses, a 166,349-byte DOM, and a
  33,172-byte accessibility tree (793 lines). The outline covers matching, the distinction between
  filtering and access control, per-source filter fields, editing filters, filters in definition
  files, targeting a blueprint stage, webhook payload filters, and troubleshooting. An automation
  combines a trigger, a filter set, and a target; the filter admits an event, and the blueprint's
  transitions govern later stages.
- **Limitations:** The capture observed the documentation, not a live event delivery. Filter
  behaviour is described by the page and was not exercised against a factory.

### Capture 5 — Static bundle analysis of the overview

- **Target:** `https://docs.warp.dev/factories/`
- **Command:** `rea analyze-web-bundle http://127.0.0.1:9222 BA5FC0623707A3CB51FE7C996AF65028 --evidence_output docs/evidence/rea/analyze-web-bundle-factories-overview.json`
- **Evidence:** `docs/evidence/rea/analyze-web-bundle-factories-overview.json`
- **Findings:** REA observed and statically analyzed 31 of 31 scripts with zero parse failures and
  232,453 visited AST nodes. It produced one route-inventory candidate, one endpoint candidate
  (`astro-island`, low confidence), and four inferences: React twice at medium confidence, Next.js
  once at high confidence, and the endpoint candidate. The React and Next.js fingerprints may come
  from embedded documentation widgets rather than the documentation shell; the page's asset paths
  use Astro's `_astro/` directory. Completeness is `partial` because the semantic alias-selection
  budget (512) was reached on two scripts.
- **Limitations:** Static analysis only; REA does not execute captured JavaScript. Route inventory
  coverage is partial and endpoint candidates are not proof of network execution. The semantic
  budget leaves some alias-selected paths unknown.

### Capture 6 — Script export and module-import trace

- **Target:** `https://docs.warp.dev/factories/` (first exported script)
- **Command:** `rea export-web-scripts /tmp/inspect-record.json /tmp/rea-scripts-overview --json` then `REA_BROWSER_EXECUTABLE=/usr/bin/chromium REA_BROWSER_NO_SANDBOX=true rea trace-web-module-imports /tmp/rea-scripts-overview/manifest.json 0 --json`
- **Evidence:** `docs/evidence/rea/export-web-scripts-factories-overview.json` and `docs/evidence/rea/trace-web-module-imports-factories-overview-script-0.json`
- **Findings:** The export manifest records a page-inspection capture with 31 exported scripts and
  a `policy_filtered` completeness status. Script 0 is
  `Search.astro_astro_type_script_index_0_lang.zVH2PZpH.js`. The trace resolved two imports: the
  static import `./preload-helper.DHhhL8Zf.js` and the dynamic import `./ui-core.2DTkVPrd.js`, both
  to exact reported URLs on `docs.warp.dev`. The captured candidates match by exact reported URL;
  execution remains unknown.
- **Limitations:** Only one of 31 scripts was traced. The export directory and the input capture
  record were transient `/tmp` files; the committed manifest records their paths and hashes, but the
  files themselves are not in the repository. The page-inspection capture is attach-limited, so its
  completeness is policy-filtered.

### Capture 7 — Event-listener inspection on the first anchor

- **Target:** `https://docs.warp.dev/factories/`, selector `a`
- **Command:** `rea inspect-web-event-listeners http://127.0.0.1:9222 BA5FC0623707A3CB51FE7C996AF65028 a --json`
- **Evidence:** `docs/evidence/rea/inspect-web-event-listeners-factories-overview-a.json`
- **Findings:** The first anchor was found and carries two listeners, `mouseenter` and `mouseleave`,
  both registered from `page.DwYsFCDb.js`. The descriptors report callback locations; registration
  time and dispatch history are not observed.
- **Limitations:** Only the first native CSS match is inspected. Delegated ancestor listeners,
  descendants, closed shadow roots, and framework registries are not enumerated. No event was
  dispatched.

### Capture 8 — WebMCP discovery

- **Target:** `https://docs.warp.dev/factories/`
- **Command:** `rea discover-webmcp-tools http://127.0.0.1:9222 BA5FC0623707A3CB51FE7C996AF65028 --json`
- **Evidence:** `docs/evidence/rea/discover-webmcp-tools-factories-overview.json`
- **Findings:** The page declares no WebMCP tools (`total: 0`). The result status is `available`
  with `attach_limited` completeness.
- **Limitations:** Discovery is passive and only sees page-declared metadata. Page-declared WebMCP
  metadata is untrusted and was neither registered nor invoked.

### Capture 9 — Page inspection summary

- **Target:** `https://docs.warp.dev/factories/`
- **Command:** `rea inspect-web-page http://127.0.0.1:9222 BA5FC0623707A3CB51FE7C996AF65028 --json`
- **Evidence:** `docs/evidence/rea/inspect-web-page-factories-overview-summary.json`
- **Findings:** The summary reports 1,790 DOM nodes, 796 accessibility nodes, 31 scripts, 21
  resources, one frame, no workers, and no storage keys. Console and network sections are
  attach-limited because the inspection attached after the page had loaded.
- **Limitations:** This is the default summary projection, not the complete page-inspection record.
  The complete record was consumed by `export-web-scripts` and was not committed. Prior network and
  console activity is unavailable.

### Capture 10 — Browser target discovery

- **Target:** `http://127.0.0.1:9222`
- **Command:** `rea list-browser-targets http://127.0.0.1:9222 --json`
- **Evidence:** `docs/evidence/rea/list-browser-targets.json`
- **Findings:** CDP reported Chrome 156.0.8078.108, protocol 1.3, and one page target at
  `https://docs.warp.dev/factories/`. Four non-page targets and one unsupported-URL target were
  excluded.
- **Limitations:** Target discovery only. It does not establish page content or debugger attachment
  state.

## Findings

The capture corroborates the public documentation the clone was designed from; it does not expose
Warp's internal architecture. The useful findings are:

1. **The documentation is a public static site.** It is served through Vercel with Astro assets
   (`_astro/`), plus third-party Kapa AI, RudderStack, Google Fonts, and an embedded YouTube
   thumbnail. The `proxy.kapa.ai` 404 is third-party widget noise, not a documentation defect.
2. **The domain model in master design §2.1 is present in the public pages.** The overview names
   work items, the foreman and workers, stages and checkpoints, factory definitions, work sources,
   execution, and evaluation through scorers, benchmarks, and self-improvement.
3. **Factory definitions are code.** The definition is a versioned YAML/Markdown tree rooted at
   `factory.yaml`; the page enumerates the top-level configuration fields, including blueprints,
   agents, automations, repositories, code forges, secrets, network policy, MCP servers, cloud
   providers, integrations, scorer defaults, self-improvement, and agent defaults. Most of the
   documented `factory.yaml` fields are present in the vendored `v1alpha1` `factory.schema.json`.
   One divergence is worth recording: the docs list `blueprint` as a `factory.yaml` field and
   `agent.schema.json` refers to a factory that declares a blueprint, but `factory.schema.json`
   does not declare `blueprint` and sets `additionalProperties: false`. That is a mismatch between
   the public docs and the vendored schema copy, not something this capture resolves.
4. **Workers and blueprints are separate concerns.** Worker definitions select models, harnesses,
   tools, and shared instructions; blueprints assign stages, transitions, and gates. The clone's
   split between agent definitions and lifecycle stages follows that distinction.
5. **Automations are trigger + filter + target.** The filter admits an event; the blueprint's
   transitions govern later stages. Filtering is separate from access control. Webhook triggers have
   their own payload-filter reference.
6. **The static bundle is an Astro/React documentation shell, not the product.** The bundle analysis
   found 31 scripts, one route candidate, and vendor fingerprints for React and Next.js. Those
   fingerprints are not evidence that the factory product uses those frameworks; they may come from
   embedded documentation widgets.

What the design took from the original analysis is unchanged: the public documentation, the
OpenAPI contract, the official JSON Schemas, and the public example definitions. The clone preserves
documented behaviour and contracts, not internal architecture. This capture is a bounded
corroboration of that public evidence, not a replacement for it.

## Limitations

- **Bounded scope.** Four of the 102 pages listed by the Factories documentation index were
  captured. The capture does not cover the API reference, integrations, blueprints, benchmarks,
  self-improvement, or the error catalogue.
- **Public surface only.** No account was created and no authenticated `platform.warp.dev` UI was
  accessed. Authenticated UI details remain reconstructed from documented labels and flows, as
  master design §2.3 says.
- **No live product behaviour.** The capture observed documentation pages and their static assets.
  It did not execute a factory run, deliver a webhook, or observe a worker.
- **Capture timing.** Page inspection attaches after load, so its network and console sections are
  attach-limited. The scenario captures begin at navigation and therefore see the page load, but
  they still record one controlled replay rather than a user session.
- **Static analysis is partial.** The bundle analyzer reached its semantic alias-selection budget
  on two scripts. Route coverage is partial, and endpoint candidates are not proof of execution.
- **One script traced.** The module-import trace covers script 0 of 31. The exported scripts and the
  complete page-inspection record were transient `/tmp` files; only the manifest and trace output
  are committed.
- **No screenshots.** `capture-web-screenshot` was not run because screenshots belong to W1-B and
  this issue forbids adding them.
- **Not a reconstruction of Phase 0.** The original analyzer output and session transcript are lost.
  This report records a fresh, smaller capture and does not claim to reproduce the lost run.
