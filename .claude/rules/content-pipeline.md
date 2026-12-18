---
paths:
  - 'scripts/**'
  - 'posts-data.json'
  - 'projects-data.json'
  - 'data/**'
---

# Related posts and projects, AI Gateway for the build-time models

<!-- Moved out of AGENTS.md (Conventions) so it loads only when Claude touches these files. Other agents: AGENTS.md links here. -->

- **Related posts and projects** (#417; `scripts/related.mjs`, `scripts/templates/related.mjs`, `styles/related.css`): the daily
  data workflow embeds every post (title, summary, tags) and project page (name, descriptions, stack) with Workers AI
  `@cf/baai/bge-base-en-v1.5` in one call and writes the 3 nearest pages of each to `data/related.json`. It calls the model
  only when `inputsSha` (the model plus every text) changes, and with no `WORKERS_AI_TOKEN` it keeps the committed file.
  `generate:site` lists them above the pager; with no file there is no list. Run by hand:
  `CLOUDFLARE_ACCOUNT_ID=… WORKERS_AI_TOKEN=… node scripts/related.mjs`, then `pnpm generate:site`.
- **AI Gateway for the build-time models** (#538; `scripts/workers-ai.mjs`): `related.mjs` and
  `render-post-audio.mjs` call Workers AI through it. With the repository variable `AI_GATEWAY` set to a gateway id
  the calls go to `gateway.ai.cloudflare.com/v1/<account>/<id>/workers-ai/<model>` (the same request and answer as
  the REST API, the same `WORKERS_AI_TOKEN`), each tagged with `cf-aig-metadata` (`script`, and `slug`/`part` for a
  reading), so the gateway's logs and analytics show cost, time and errors per run and per post. Without the variable
  they call the REST API directly, as before. For an authenticated gateway, add the secret `AI_GATEWAY_TOKEN`
  (sent as `cf-aig-authorization`). Gateway settings (dashboard, AI > AI Gateway): logs on; rate limit about 100
  requests a minute (a reading is about one request per 1,800 characters, so a long post is around 10); caching
  optional (the scripts already skip unchanged inputs, and the embeddings go out as one batch, so a repeat is rare).
  The zone token in `.cloudflare.env` can't read AI Gateway. To check the route without waiting for a post to change, run
  the **AI Gateway check** workflow (`ai-gateway-check.yml`, on demand): one tiny embedding by the same route, logged in
  the gateway with `script=check`.
