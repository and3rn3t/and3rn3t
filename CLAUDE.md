# CLAUDE.md — and3rn3t portfolio

@AGENTS.md

`AGENTS.md` (imported above) is the single source of truth for stack, commands, and conventions; area rules in `.claude/rules/` load when you touch matching files. `docs/ARCHITECTURE.md` has Mermaid diagrams of the routing, content pipeline, MCP server, crons and deploy. This file only holds Claude-specific additions.

## Claude-specific notes

- Run `pnpm validate` before declaring a change done.
- Prefer the Cloudflare MCP connector (Cowork sessions) for inspecting the Worker/KV over guessing from config.
- Repo skills live in `.claude/skills/`: `ship-worker` and `zone-apply` change production and only run when Matt names them ("deploy", "run pnpm zone --only headers --apply"); `qa-live` is read-only. Subagents in `.claude/agents/`: `csp-reviewer` (does a change need the CSP hashes re-applied?) and `lighthouse-triage` (runner noise or real regression?).
- A PreToolUse hook (`.claude/hooks/guard-generated.mjs`) blocks Edit/Write on generated files (`posts/`, `projects/`, `status/`, `year/`, `services/`, `quote/`, `ai-apps/`, `agreement/`, `data/years/`, `feed.xml`, `llms.txt`, `404.html`, the business home `index.html`, `github-data.json`, the cover SVGs, and the `gen:` regions of `work/index.html` and the project/blog entries of `sitemap.xml`) and names the data file or template to edit instead. Run `pnpm generate:site` from Bash to regenerate; that is not blocked.
- `.mcp.json` registers the site's own `/mcp` and the Cloudflare API MCP; Claude Code asks for approval the first time.

## CSS

Use the design-system tokens, never raw values: `--space-*` for padding, margin and gap, `--font-size-*`, `--line-height-*`, `--font-weight-*`, `--letter-spacing-*`, and the colour tokens (`--surface`, `--text`, `--accent`, …). The full list with values, and exactly what `pnpm lint:css` fails, is in `.claude/rules/css.md`, which loads when you touch a CSS file: read it before writing CSS anywhere else. `pnpm validate` also runs `check:refs` (broken or unpublished file references) and `check:copy` (gendered pronouns in the site's own words).
