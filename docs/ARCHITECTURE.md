# Architecture

How andernet.dev fits together, in diagrams. [`AGENTS.md`](../AGENTS.md) holds the rules and the reasons;
this page is the map. Each diagram names the files to open next.

- [System overview](#system-overview)
- [Request routing](#request-routing)
- [Content pipeline](#content-pipeline)
- [Page startup](#page-startup)
- [MCP server](#mcp-server)
- [Scheduled work](#scheduled-work)
- [CI and deploy](#ci-and-deploy)

## System overview

One Cloudflare Worker (`and3rn3t-portfolio`) serves everything. The pages are static assets, copied from
the repo with no bundler; the Worker's own code answers only the paths listed in `runWorkerFirst`
(`worker/cloudflare.config.ts`).

```mermaid
flowchart LR
    visitor([Browser])
    agent([AI agent])

    subgraph edge["Cloudflare: andernet.dev"]
        assets["Static assets<br/>dist-site/ + _headers"]
        worker["Worker<br/>worker/index.js"]
        presence[("Presence DO<br/>live sockets")]
        counter[("Counter DO<br/>page views")]
        kv[("VIEWS_KV<br/>snapshots")]
        d1[("D1<br/>webmentions")]
        ae[("Analytics Engine<br/>portfolio_metrics")]
    end

    github[(GitHub API)]

    visitor -->|pages, files| assets
    visitor -->|/api/*| worker
    agent -->|/mcp, /.well-known/*| worker
    worker --> presence
    worker --> counter
    worker --> kv
    worker --> d1
    worker --> ae
    worker -->|activity| github
    worker -->|ASSETS binding:<br/>*-data.json| assets
```

| Part                | Where                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------- |
| Pages and styles    | `index.html`, generated `posts/` `projects/` …, `styles/`                                    |
| Browser code        | `main.js`, `modules/`, `modules/utils/` (shared with the Worker)                             |
| Hero simulation     | `assembly/hero-sim.ts` → `modules/wasm/hero-core.wasm`; WebGPU port in `modules/hero-gpu.js` |
| Worker              | `worker/` (one file per route or concern)                                                    |
| What gets published | `PUBLISHED` in `scripts/site-files.mjs`                                                      |
| Zone settings       | `scripts/cloudflare-zone.mjs` (`pnpm zone`)                                                  |

## Request routing

The Worker answers both `andernet.dev/api/<path>` and `<path>` on its `workers.dev` address
(`routePath()` strips the prefix). Anything not in `runWorkerFirst` never runs the Worker.

```mermaid
flowchart TD
    req[Request to andernet.dev] --> rwf{"Path in<br/>runWorkerFirst?"}
    rwf -->|no| static["Static asset<br/>or 404.html"]
    rwf -->|yes| disc{"Discovery document?<br/>worker/discovery.js"}
    disc -->|yes| discResp["api-catalog, server card,<br/>agent skills, ai-catalog, OpenAPI"]
    disc -->|no| mcp{"/mcp?"}
    mcp -->|yes| mcpSrv["MCP server<br/>worker/mcp.js"]
    mcp -->|no| routes{"In ROUTES?<br/>after /api is stripped"}
    routes -->|yes| handler["/health /edge /stats /activity<br/>/presence /views /csp-report<br/>/client-error /webmention(s)"]
    routes -->|no| audio{"/audio/*?"}
    audio -->|yes| ranged["Byte ranges<br/>worker/ranges.js"]
    audio -->|no| fallback[ASSETS.fetch]

    handler -.->|every request| telemetry[("Analytics Engine<br/>worker/telemetry.js")]
```

On the client, `modules/config.js` picks the API base by hostname, and `sw.js` never caches `/api/`, `/mcp` or
`/.well-known/`.

## Content pipeline

Most HTML is generated. Edit the data files or `scripts/templates/`, run `pnpm generate:site`, and commit
the output: `pnpm check:generated` fails CI on any drift.

```mermaid
flowchart LR
    subgraph hand["Edited by hand"]
        posts[posts-data.json]
        projects[projects-data.json]
        exp[experience-data.json]
        lab[lab-data.json]
        tpl[scripts/templates/]
    end

    subgraph daily["Refreshed daily by CI"]
        gh[github-data.json]
        health[repo-health.json]
        lh[lighthouse-history.json]
        data["data/changelog.json<br/>data/radar.json<br/>data/webmentions.json"]
    end

    gen{{pnpm generate:site}}

    subgraph out["Generated, committed"]
        pages["posts/ projects/ status/ lab/<br/>year/ changelog/ radar/ 404.html<br/>index.html (business home) services/ quote/ ai-apps/ agreement/"]
        idx["work/index.html gen: blocks"]
        feeds["feed.xml, sitemap.xml, llms.txt"]
        covers[images/projects/*-cover-*.svg]
    end

    build{{pnpm build:site}}
    dist["dist-site/<br/>+ _headers with CSP hashes<br/>+ service worker build id"]

    hand --> gen
    daily --> gen
    gen --> pages & idx & feeds & covers
    out --> build
    build --> dist
```

Other generators, run by hand and committed: `pnpm generate:og` (OG cards), `pnpm build:icons` (SVG sprite),
`pnpm build:brand` (logo set), `pnpm build:wasm` (hero), `pnpm capture:screenshots` (project screenshots).

## Page startup

`main.js` keeps the critical path short and starts every other feature on its own. No optional feature waits
for another, and none is imported statically from `main.js`. `tests/e2e/budgets.spec.js` holds the limits.

```mermaid
sequenceDiagram
    participant HTML as work/index.html
    participant Main as main.js
    participant Mods as modules/*
    participant API as Worker /api

    HTML->>HTML: inline theme script sets data-theme (before paint)
    HTML->>Main: module script
    Main->>Main: service worker, error handlers, theme, menu, nav, UI shell
    Main-->>HTML: app:ready (budget: 10 scripts, 60 KB)
    par whenNear: the visitor scrolls close
        Main->>Mods: GitHub stats, project health, contact form
    and whenIdle
        Main->>Mods: hero, currently, edge and presence, views, WebMCP, lab
    end
    opt palette or help key, first use
        Main->>Mods: command palette
    end
    Mods->>API: /views and /edge after whenActivated(), presence socket once visible
    Note over Main,Mods: settled budget: 28 scripts, 130 KB, CLS 0.01
```

## MCP server

A read-only, stateless MCP server at `andernet.dev/mcp`. Its tools read the published `*-data.json` files
through `worker/site-data.js` (the Worker's own `ASSETS` binding). Adding a tool means updating the server card,
`SKILL_MD` and the OpenAPI document too; tests check they agree.

```mermaid
flowchart LR
    client([MCP client]) -->|POST /mcp| limiter{MCP_LIMITER}
    limiter --> server["worker/mcp.js<br/>McpServer, stateless"]

    server --> profile["mcp/profile.js<br/>get_profile, list_experience"]
    server --> proj["mcp/projects.js<br/>list_projects, get_project,<br/>show_project (MCP App)"]
    server --> postsT["mcp/posts.js<br/>list_posts, get_post"]
    server --> healthT["mcp/site-health.js<br/>get_recent_activity, get_site_stats,<br/>show_status (MCP App)"]
    server --> changes["mcp/site-changes.js<br/>get_stack, recent_changes"]
    server --> pr["mcp/prompts-resources.js<br/>3 prompts, post/project resources"]
    server --> svc["mcp/services.js<br/>list_services, get_service,<br/>find_openings"]

    profile & proj & postsT & changes & pr & svc --> sitedata["worker/site-data.js"]
    sitedata --> json[("*-data.json,<br/>data/*.json")]
    healthT --> snap[("snapshots, stats")]
    svc -->|openings| snap
```

`mcp/shared.js` holds the result shapes, the output schemas and the `registerTool` wrapper that times each call
for `/status/`.

## Scheduled work

Three Worker crons (`CRONS` in `worker/cloudflare.config.ts`), each in its own invocation so a slow one cannot hold up the
others, plus the GitHub Actions schedules.

```mermaid
flowchart TB
    subgraph worker["Worker crons"]
        c5["*/5 * * * *"] --> probe["Uptime probe<br/>worker/probe.js"]
        c5 --> snaps["Refresh /activity and /stats<br/>snapshots into KV"]
        cwm["2-57/5 * * * *"] --> wm["Verify queued webmentions<br/>worker/webmention.js"]
        cb["30 6 * * *"] --> bc["Real-browser check<br/>worker/browser-check.js"]
    end

    subgraph actions["GitHub Actions (UTC)"]
        data["Daily: update-github-data<br/>data refresh → auto-merged PR"]
        sc["07:20 daily: site-check<br/>live checks, probe, browser check,<br/>Worker deployed"]
        wk["Mon: lighthouse 08:00, mcp-eval 07:40,<br/>weekly-digest 09:00"]
        yr["1 Jan: year-review → PR"]
    end

    probe & bc --> ae[(Analytics Engine)]
    ae --> sc
```

## CI and deploy

`main` is protected. A PR runs the checks below; a merge that touches a published path, the Worker or the build
deploys the site and the Worker together as one version tagged with the commit.

```mermaid
flowchart LR
    pr([Pull request]) --> quality["quality.yml<br/>pnpm validate + check:generated"]
    pr --> e2e["e2e.yml<br/>Playwright + axe, 2 shards<br/>→ E2E result"]
    pr --> diff["site-diff.yml<br/>size + CSP report comment"]
    pr --> sec["codeql, gitleaks,<br/>dependency-review, actionlint"]

    quality & e2e --> merge{{merge to main}}
    merge --> verify["deploy-site.yml: verify"]
    verify --> deploy["pnpm deploy:worker<br/>build:site + cf deploy --tag sha"]
    deploy --> live([andernet.dev])
    deploy --> lhci["Lighthouse<br/>desktop + mobile"]
```

`pages.yml` is a dispatch-only GitHub Pages rollback, kept until two weeks after the 2026-12-05 cut-over (#414).
D1 migrations are never run by the deploy: apply them by hand first (see Webmentions in `.claude/rules/worker.md`).
