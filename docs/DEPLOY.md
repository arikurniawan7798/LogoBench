# Hosting the read-only demo

LogoBench is a single-user app with no login. To show it publicly (for a portfolio, say), run it in **demo mode**:
the server seeds five invented sample brands at startup and serves them read-only.

What a visitor can and cannot do in demo mode:

- **Can** browse every project and tab (reviews, advanced reviews, colors, type, mockups, exports, identity), open the
  stored comparison and the form template, download the logo pack, identity zip, PDF report and mockup PNGs, and switch
  themes.
- **Cannot** change or upload anything. Every write (uploads, the Tools page generators, renames, reviews, suggestions,
  saving colors, type, briefs, forms or settings, comparisons, Create identity, deletes) is refused with
  `403 DEMO_MODE` before any request body is read, and the controls for them are disabled with an explanation. The demo
  never parses or renders a file a visitor sends. No AI provider is ever called and no provider credential (`GEMINI_API_KEY`, `OPENAI_COMPAT_API_KEY`,
  `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`) is ever read.
- The sample data lives in an ephemeral folder and is **re-seeded on every cold start** (it takes about 2 seconds;
  `/api/health` answers `503` until it is ready, then `200`). Nothing a visitor does survives a restart, because
  nothing a visitor does is stored in the first place.

Free tiers change. Everything below about pricing and limits was checked on **2026-12-15** against the providers'
own pages (linked). **Terms can change; re-check them before deploying.**

## Contents

1. [Recommended: Render free web service](#1-recommended-render-free-web-service)
2. [Run the demo container locally](#2-run-the-demo-container-locally)
3. [Not recommended / verify first: Hugging Face Spaces](#3-not-recommended--verify-first-hugging-face-spaces)
4. [Avoiding costs](#4-avoiding-costs)
5. [Configuration reference](#5-configuration-reference)

## 1. Recommended: Render free web service

Render's free web service has no monthly charge and, **as long as no payment method is on file**, its documented
behavior on hitting a limit is to suspend or stop builds rather than to bill. From
[Render: Deploy for Free](https://render.com/docs/free) and [Render pricing](https://render.com/pricing)
(checked 2026-12-15):

| Item | What Render says |
|---|---|
| Price | Free instance type: "$0/month", 512 MB RAM |
| Instance hours | "750 Free instance hours to each workspace per calendar month"; spun-down time does not count. Over the limit, Render "suspends all of your Free web services until the start of the next month". |
| Spin-down | A Free web service is spun down after "15 minutes without receiving any inbound traffic"; the next request waits about one minute while it starts again. |
| Disk | Ephemeral: local changes are lost on redeploy, restart or spin-down. Free services cannot attach persistent disks. |
| Outbound bandwidth | Hobby workspace: "5 GB included per month (then $0.15 per GB)". The free-tier page: "If you haven't added a payment method, Render instead suspends all of your Free services for the remainder of the month." |
| Build minutes | Hobby workspace: "500 mins per month (then $5 per 1K mins)". Without a payment method (or at your pipeline spend limit), new builds are disabled for the rest of the month; running services keep running. |
| Payment card | Render's marketing pages describe the free tier as not needing a card, but Render staff on the community forum say a card is sometimes requested for account verification (a $1 authorization that is cancelled). Render's docs do not state a rule. |

**The catch, stated plainly:** if Render asks you to add a card and you do, the bandwidth and build-minute overages
above can be billed. The demo is small (the whole app is well under 1 MB of JS/CSS per first visit, plus images you
choose to view), the rate limiter caps each visitor, and builds only run when you deploy manually, so staying inside
5 GB and 500 minutes is very likely for a portfolio demo, but it is not guaranteed. If you want zero risk of a bill,
**do not add a payment method**; if Render will not let you deploy without one, stop and use option 2 (local) instead,
or accept the risk knowingly and set the build pipeline spend limit (Workspace > Settings > Build Pipeline) to its
lowest value.

### Steps

1. Push this repository to GitHub (it already is: `arikurniawan7798/LogoBench`).
2. Sign in at [dashboard.render.com](https://dashboard.render.com) with GitHub. **Do not add a payment method.**
3. Choose **New > Blueprint**, select the repository, and let Render read `render.yaml`. It defines one web service,
   `logobench-demo`, with `runtime: docker`, **`plan: free`**, `healthCheckPath: /api/health` and manual deploys.
   Do not change the instance type, and do not add disks, databases, cron jobs or other services.
   (Without Blueprints: **New > Web Service**, pick the repository, Language **Docker**, Instance Type **Free**, Health
   Check Path `/api/health`, and add the environment variables `PORT=10000` and `TRUST_PROXY=1`.)
4. **Do not add `GEMINI_API_KEY`, `OPENAI_COMPAT_API_KEY`, `CLOUDFLARE_ACCOUNT_ID` or `CLOUDFLARE_API_TOKEN`** (or any
   other secret). Demo mode never reads them, and the image contains none.
5. Deploy. The first build takes several minutes (it installs dependencies and builds the web app). The log then shows
   `Seeding demo data ... Demo data ready in 1.x s.` and Render marks the service live once `/api/health` returns 200.
6. Open `https://<service-name>.onrender.com`. You do not need `ALLOWED_HOSTS`: Render passes the service's own
   host name in `RENDER_EXTERNAL_HOSTNAME` and the demo trusts it automatically. For a custom domain you already own,
   add `ALLOWED_HOSTS=demo.example.com` (exact names, comma-separated, or one leading wildcard such as
   `*.onrender.com`). Other host names get `403`.
   Check the rate-limit keying once: the log's startup line says `Trust proxy: 1 hop(s)`. Render puts a proxy in front
   of the service; if visitors ever see `429 Too many requests` while barely using the demo, all visitors may be
   sharing one address (the proxy chain is longer than one hop), and `TRUST_PROXY` needs raising. The app never shows
   client IPs in responses or logs, so judge by that behavior.
7. Confirm it costs nothing: in the dashboard the service shows the **Free** instance type, and
   **Workspace > Billing** shows no payment method and **$0** of usage charges. Check Billing again after a few weeks.
8. Put the URL in the README (there is a marked placeholder comment in the "Live demo" section).

Expect the first visit after 15 idle minutes to take about a minute (cold start plus the 2-second re-seed).

### Suspend or delete

- **Suspend:** the service's **Settings > Suspend Web Service**. A suspended service serves nothing and uses no hours.
- **Delete:** **Settings > Delete Web Service** (and delete the Blueprint if you created one). Nothing else needs
  cleaning up: the demo has no database, disk or other resources.

## 2. Run the demo container locally

Always free, and the easiest way to check the image before deploying it. Needs Docker.

```sh
docker build -t logobench-demo .
docker run --rm -p 8080:8080 logobench-demo
# open http://localhost:8080
```

The container listens on `0.0.0.0:8080` inside, runs as the unprivileged `node` user, seeds the sample data into
`/tmp/logobench-demo` on start, and has a `HEALTHCHECK` on `/api/health`.

The Host guard accepts `localhost:<PORT>` and `127.0.0.1:<PORT>`, where `<PORT>` is the port the server listens on
*inside* the container. So publish the same port on both sides (`-p 8080:8080`, or `-e PORT=9000 -p 9000:9000`). With a
different host port, for example `-p 3000:8080`, the browser sends `Host: localhost:3000` and gets `403`; use matching
ports (`ALLOWED_HOSTS` only takes DNS names on 80/443, so it cannot fix this).

Leave `TRUST_PROXY` unset for a plain `docker run`: without a proxy in front, `X-Forwarded-For` comes straight from the
client, and trusting it would let anyone pick their own rate-limit key. The image does not set it; `render.yaml` does,
because Render has a proxy in front.

CI builds this image (without pushing it anywhere) on every push and pull request, in the `docker-build` job of
`.github/workflows/ci.yml`, then runs it and checks that health turns 200 within 60 s, the home page is served with a
CSP, and a write is refused with `403 DEMO_MODE`. GitHub Actions minutes are free for public repositories.

Without Docker, the same demo runs from a checkout (Node 20.19 or newer):

```sh
npm ci
npm run build -w web
# POSIX shells:
DEMO_MODE=1 PORT=8080 npm run serve -w server
# PowerShell:
$env:DEMO_MODE=1; $env:PORT=8080; npm run serve -w server
```

## 3. Not recommended / verify first: Hugging Face Spaces

As of 2026-12-15, the [Spaces overview](https://huggingface.co/docs/hub/spaces-overview) says: "Static Spaces are free
for everyone. Gradio and Docker Spaces run on compute and require a paid plan to create: PRO for personal accounts, Team
or Enterprise for organizations." The default **CPU Basic** hardware (2 vCPU, 16 GB RAM, non-persistent disk) is
listed as "FREE" per hour, and free hardware "will 'go to sleep' and stop executing after a period of time if unused",
but creating the Docker Space itself needs a paid plan. That fails the "costs nothing" rule, so this path is **not
recommended**. If those terms change, or you already pay for PRO for other reasons, this is how it would work.

A Space is its own git repository on huggingface.co. Create a **Docker** Space (hardware: **CPU Basic**, never an
upgrade), then put two files in it.

`README.md` (the front matter is the Space configuration):

```yaml
---
title: LogoBench demo
colorFrom: indigo
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
license: mit
short_description: Read-only LogoBench demo with sample data, no AI calls
---

Read-only demo of [LogoBench](https://github.com/arikurniawan7798/LogoBench). Sample data only; nothing is stored.
```

`Dockerfile` (builds this repository's code at a fixed commit; replace `<commit-sha>` with the commit you want to show,
and keep `PORT` equal to `app_port`):

```dockerfile
FROM node:22-bookworm-slim AS src
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN git clone https://github.com/arikurniawan7798/LogoBench.git /src && git -C /src checkout <commit-sha>

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=src /src/package.json /src/package-lock.json ./
COPY --from=src /src/server/package.json server/package.json
COPY --from=src /src/web/package.json web/package.json
RUN npm ci --no-audit --no-fund
COPY --from=src /src/web web
RUN npm run build -w web

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=src /src/package.json /src/package-lock.json ./
COPY --from=src /src/server/package.json server/package.json
COPY --from=src /src/web/package.json web/package.json
RUN npm ci --omit=dev --no-audit --no-fund --workspace server --include-workspace-root=false && npm cache clean --force
# Set after the install. Spaces run behind a proxy, hence TRUST_PROXY=1.
ENV NODE_ENV=production DEMO_MODE=1 HOST=0.0.0.0 PORT=7860 TRUST_PROXY=1 UV_THREADPOOL_SIZE=8
COPY --from=src /src/server/src server/src
COPY --from=src /src/server/data-static server/data-static
COPY --from=src /src/server/tsconfig.json server/tsconfig.json
COPY --from=build /app/web/dist web/dist
USER node
EXPOSE 7860
WORKDIR /app/server
CMD ["node", "--import", "tsx", "src/index.ts", "--serve-web"]
```

Spaces set `SPACE_HOST` (`<owner>-<space>.hf.space`), which the demo trusts automatically, so `ALLOWED_HOSTS` is not
needed. Do not add any secrets. Spaces can also be embedded in an iframe on huggingface.co; LogoBench sends
`X-Frame-Options: DENY`, so open the app at its own `*.hf.space` URL rather than the embedded view.

## 4. Avoiding costs

- **No AI, no key.** Demo mode makes zero model calls: the write guard refuses every AI route and, as a second line,
  the server's provider in demo mode refuses every call. It never reads `GEMINI_API_KEY` or any other provider credential (or `.env`). **Do not add a
  Gemini key, a Cloudflare token or any other secret to the hosting environment.**
- **Nothing to pay for around it.** No database, no persistent disk, no object storage, no paid add-ons, no analytics,
  no CDN, no container registry (the host builds the image from the repository), and no custom domain purchase is
  needed (the platform's subdomain works).
- **Rate limits** protect the free CPU and bandwidth: per visitor (IPv4 address or IPv6 /64), 120 API requests per
  minute and 30 per minute for the heavy renders (mockup PNGs, zips, PDF report). Only 2 renders run at a time, at most
  1 per visitor; others wait in a queue (at most 24 waiting, 6 per visitor, 20 s each). A render keeps its slot until it
  has finished, even if the visitor closed the page. Over a limit the server answers `429` (or
  `503` when a render waited too long for a slot) with `Retry-After`. Static files, the health check and the mode check (`/api/config`) are not limited.
- **No uploads.** The demo renders only its own seeded logos; it accepts no files at all. See
  [SECURITY.md](../SECURITY.md) for why that matters (pathological SVGs).
- **Spin-down and cold starts** are normal on free plans: the first request after idling waits for a start (about a
  minute on Render), then the demo re-seeds in about 2 seconds.
- **Outbound traffic.** The only outbound requests the demo can make are to Google Fonts (`fonts.googleapis.com`,
  `fonts.gstatic.com`), when someone downloads an identity zip; the font files are then cached in the ephemeral data
  folder. Google Fonts is free.
- **Builds.** `render.yaml` sets `autoDeploy: false`, so pushes to GitHub do not trigger builds; deploy by hand when
  you want to update the demo.
- **Stop it any time:** suspend or delete the service (see the Render section). Check the provider's billing page now
  and then.

## 5. Configuration reference

All optional; without them LogoBench behaves exactly as before (loopback only, strict Host guard, full read-write).

| Variable | Default | Meaning |
|---|---|---|
| `DEMO_MODE` | off | `1` or `true`: read-only demo with seeded sample data (see above). The Docker image sets it. |
| `HOST` | `127.0.0.1` | Listen address. A non-loopback address (for example `0.0.0.0`) is refused unless `DEMO_MODE` is on: "Binding to a non-loopback address is only allowed in DEMO_MODE: LogoBench has no login". |
| `PORT` | `3001` (image: `8080`) | Listen port. |
| `ALLOWED_HOSTS` | none | Demo mode only. Extra public host names for the Host/Origin guard: exact names or one leading wildcard (`*.onrender.com` matches `x.onrender.com`, not `evilonrender.com` or `a.b.onrender.com`), comma-separated, case-insensitive, with an optional `:80`/`:443`. `RENDER_EXTERNAL_HOSTNAME` and `SPACE_HOST` are added automatically. |
| `TRUST_PROXY` | off | Number of reverse proxies in front of the app, so the rate limiter sees the visitor's IP from `X-Forwarded-For` instead of the proxy's. Not set by the image; `render.yaml` sets `1`. Never set it without a proxy in front (clients could then choose their own key). |
| `DATA_DIR` | `data/` (demo: `<os temp>/logobench-demo`) | Where data lives. In demo mode an empty folder is seeded at startup. |
| `DEMO_REPO_URL` | the GitHub repository | Demo mode only: the banner's "Get the source on GitHub" link (must be `https://`). |
| `GEMINI_API_KEY`, `OPENAI_COMPAT_API_KEY`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | none | Local mode only: AI provider credentials (see the README's [AI providers](../README.md#ai-providers)). Never read in demo mode; never set them on a demo host. |
