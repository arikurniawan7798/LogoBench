<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logobench-dark.png">
    <img src="docs/brand/logobench-light.png" alt="LogoBench" width="420">
  </picture>
</p>

# LogoBench

**A local-first workbench for logo designers: upload a logo, get a structured AI critique, and turn it into a small,
client-ready brand identity (palette, type, mockups, export files and an offline identity page).**

[![CI](https://github.com/arikurniawan7798/LogoBench/actions/workflows/ci.yml/badge.svg)](https://github.com/arikurniawan7798/LogoBench/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20.19-339933?logo=node.js&logoColor=white)](package.json)

![LogoBench review of a demo logo: five scored dimensions with reasons and a brand-personality read](docs/screenshots/review.png)

LogoBench is a single-user app that runs on your own machine (it listens on `127.0.0.1` only). The AI model gives an
opinion; everything else (color extraction, contrast checks, mockups, exports, PDF and zip files) is deterministic
code. All brands in the screenshots are invented demo data from `npm run seed:demo`.

## What it does

- **Review**: five scores out of 10 (readability, originality, balance, scalability, misreading safety), each with a
  one-sentence reason, plus a summary and a six-trait brand-personality read.
- **Advanced review**: prioritized fixes, a pre-delivery checklist and presentation ideas, read against the project brief,
  with a designed, multi-page **PDF report**.
- **Compare** 2 or 3 concepts side by side, scored on the same dimensions, with a recommended pick and notes.
- **Colors**: palette extracted from the logo and sorted into main, support and neutral roles; HEX, RGB and CMYK
  (CMYK is a naive conversion, labelled approximate); optional AI naming; editable; contrast ratios against your neutrals.
- **Typography**: heading, body and optional accent fonts from a curated list of 41 Google Fonts, with a computed web and
  social size scale.
- **Mockups**: website header, mobile screen, app icon, favicon in a browser tab and business card, rendered as PNG
  with the logo, the project name and your saved colors.
- **Export**: a logo pack zip (cleaned SVG, recolored SVG variants, transparent PNGs at 256/512/1024 px, a JPG and
  favicons including `favicon.ico`), plus standalone favicon and background generators on the Tools page.
- **Client forms**: build questionnaires, fill them per project; answers become part of the brief the model reads.
- **Create identity**: one click runs review, colors, type, mockups and the identity bundle in sequence and streams
  progress; the result is a zip with a single `index.html` brand page (logo, palette, type, mockups, fonts) that
  works offline.
- **History**: projects keep every uploaded version; rename a project at any time (mockups and exports use the name);
  reviews and compares are stored.
- **Light, Dark and Auto** themes, keyboard shortcuts (press `?`), and a first-run guide that checks whether an AI key
  is configured.

## Live demo / host your own

<!-- LIVE DEMO URL: add the deployed demo link here after deploying (see docs/DEPLOY.md), e.g. "Try it: https://<name>.onrender.com" -->

LogoBench has a read-only **demo mode** for hosting a public showcase: it seeds the invented sample brands at startup,
disables every write, every upload and every AI call (visitors can browse everything and download the files, but cannot
change or upload anything), adds per-IP rate limits and security headers, and never reads an API key. A `Dockerfile` and
a free-plan Render Blueprint (`render.yaml`) are included; [docs/DEPLOY.md](docs/DEPLOY.md) has step-by-step
instructions, the free-tier terms as checked, and how to keep the cost at zero.

## Screenshots

| | |
|---|---|
| ![Logos page with four demo brands](docs/screenshots/home.png) Logos | ![Advanced review with brief, fixes, checklist and presentation ideas](docs/screenshots/advanced.png) Advanced review |
| ![Colors tab with palette roles and HEX, RGB and CMYK values](docs/screenshots/colors.png) Colors | ![Type tab with heading, body and accent fonts and size scales](docs/screenshots/type.png) Type |
| ![Mockups tab: website, mobile, app icon, favicon and business card](docs/screenshots/mockups.png) Mockups | ![Create identity run with all five steps done](docs/screenshots/identity.png) Create identity |
| ![Compare result for two concepts with scores and a recommendation](docs/screenshots/compare.png) Compare | ![First page of the generated PDF review report](docs/screenshots/pdf-report.png) PDF report |
| ![Review tab in dark mode](docs/screenshots/review-dark.png) Dark mode | ![Export tab listing the logo pack contents](docs/screenshots/export.png) Export |

## Quick start

Requirements: Node.js 20.19 or newer (CI uses Node 22).

```sh
git clone https://github.com/arikurniawan7798/LogoBench.git
cd LogoBench
npm install
cp .env.example .env        # Windows: copy .env.example .env
# put your key in .env:  GEMINI_API_KEY=...
npm start
```

Open http://127.0.0.1:3001. A free-tier [Gemini API key](https://aistudio.google.com/apikey) works. Alternatives:
Cloudflare Workers AI's free daily allowance, the free models of another OpenAI-compatible provider, or a local
[Ollama](https://ollama.com) model, with an optional backup provider (see [AI providers](#ai-providers)).

### Try it without an API key

```sh
npm install
npm run seed:demo           # writes invented demo brands to data-demo/ (your data/ is never touched)
npm run start:demo          # same as DATA_DIR=data-demo npm start; works in cmd, PowerShell and POSIX shells
```

The demo has five projects (one with two versions) with reviews, palettes, type systems, briefs, a filled client form and
a stored comparison; reviews, colors, type, mockups, exports and the comparison can all be browsed without a key.
Anything that asks the model for something new needs a key: Run review / Re-run, Run advanced review, Suggest with AI,
a new comparison, and the AI steps of Create identity (which then fall back to the saved palette and type). The seed
also stores advanced reviews, which the Advanced tab shows (with the PDF report download) without a new run. The
identity zip downloads its fonts from Google Fonts when it is built.
`npm run seed:demo` refuses to write into a non-empty folder; `npm run seed:demo -- --force` recreates the demo data.

For development, `npm run dev` starts the API with reload plus the Vite dev server on http://localhost:5173 (which proxies
`/api` to port 3001).

## Keyboard shortcuts

Press `?` anywhere for the list. Shortcuts only navigate, move focus or switch the theme, so they are safe in the
read-only demo. They are ignored while you type in a field and whenever Ctrl, Cmd or Alt is held, and the single-key
shortcuts can be turned off in the help dialog.

| Keys | Action |
|---|---|
| `?` | Show the shortcuts |
| `g` then `h` / `c` / `f` / `t` / `s` | Go to Logos, Compare, Forms, Tools or Settings |
| `1` … `7` | On a logo: open Review, Advanced, Colors, Type, Mockups, Export or Identity |
| `/` | Filter the logo list (shown from 6 logos) |
| `t` | Cycle the theme: Light, Dark, Auto |
| `Esc` | Close a dialog or the menu |

## Performance and accessibility

Measured on 2026-12-15 against the production build in demo mode (`DEMO_MODE=1`, seeded data), Lighthouse 13.6
(headless Chromium, median of 3 runs, default mobile and desktop presets):

| Page (demo mode) | Performance mobile | Performance desktop | Accessibility | Best practices | SEO |
|---|---|---|---|---|---|
| Logos (home) | 100 | 100 | 100 | 100 | 100 |
| Logo: Review | 92 | 100 | 100 | 100 | 100 |
| Logo: Mockups | 89 | 100 | 100 | 100 | 100 |
| Logo: Colors | 89 | 100 | 97 (see below) | 100 | 100 |

The Colors tab keeps one known axe `color-contrast` finding on purpose: its "In use" preview shows *your* palette as it
is (here a dark indigo link on a dark neutral) and states the contrast ratio and AA verdict next to it. Everything else
passes axe-core with no violations on every page, in light and dark, at desktop and 390 px widths, in demo and local
mode. The main bundle is 217 kB (69 kB gzipped; served brotli-compressed, about 60 kB) (pages and project tabs are code-split); hashed assets are served with a one-year
immutable cache.

## Tech stack

| Layer | Tools |
|---|---|
| Web | React 18, TypeScript, Vite 5, Tailwind CSS v4 (`@tailwindcss/vite`), bundled Inter font (no CDN requests) |
| API | Node.js, Express 4, TypeScript run with `tsx`, multer (uploads), zod 4 (validation of requests, stored files and model output) |
| AI | `Provider` interface with Gemini, Ollama, a generic OpenAI-compatible adapter and Cloudflare Workers AI (all plain `fetch`), plus a primary/backup fallback chain |
| Images and files | sharp (rasterizing, color extraction, mockups, PNG/JPG/ICO), pdfkit (PDF report), fflate (zips), fast-xml-parser (SVG sanitizing) |
| Storage | Plain JSON and image files under `DATA_DIR` |
| Tests | Vitest, supertest, Testing Library, jsdom; GitHub Actions on Ubuntu |

## Architecture

```mermaid
flowchart TB
  SPA["Browser: React SPA"]
  subgraph server["Express on 127.0.0.1"]
    Guard["Host / Origin guard"] --> Routes["Express routers under /api"]
    Routes --> Services["Services"]
    Services --> Cache["Review cache<br/>image hash + prompt version<br/>+ provider + model + brief hash"]
    Services --> Provider["Provider interface"]
    Provider --> Chain["Fallback chain<br/>primary, then optional backup on<br/>rate limit / network / daily quota"]
    Provider -.->|"tests and demo seed"| Fake["FakeProvider"]
    Services --> Sharp["sharp<br/>rasterize, colors, mockups, PNG/JPG/ICO"]
    Services --> Pdf["pdfkit: PDF report"]
    Services --> Zip["fflate: logo pack and identity zips"]
    Services --> Store["File Store in DATA_DIR<br/>atomic writes, confined paths"]
  end
  SPA -->|"fetch /api, same origin"| Guard
  subgraph ai["AI providers (one primary, one optional backup)"]
    Gemini["Gemini REST API"]
    Ollama["Ollama HTTP API"]
    Compat["OpenAI-compatible API<br/>OpenRouter, Mistral, Groq, local server"]
    Cloudflare["Cloudflare Workers AI<br/>/ai/v1 or /ai/run<br/>catalog check: free models only"]
  end
  Chain --> Gemini
  Chain --> Ollama
  Chain --> Compat
  Chain --> Cloudflare
```

The browser only talks to the local Express server. In production (`npm start`) Express also serves the built SPA;
in development Vite serves it and proxies `/api`. Model calls go through one `Provider` interface (`generateJson`
with a zod schema), so Gemini, Ollama, the OpenAI-compatible and Cloudflare adapters and the test fake are
interchangeable. With a backup provider configured, a `FallbackProvider` asks the backup only when the primary is rate
limited (after its own backoff), unreachable, or out of its daily free allowance; key, model and answer problems are
reported, never hidden behind the backup. Reviews are cached on disk under a key built from `sha256(image bytes)`, the
prompt version, the provider, the model and `sha256(brief)`; a stored review counts as a hit for any provider in the
chain, a fresh one is stored under the provider that actually answered, and every AI result records who answered (shown
as "Answered by ..." in the app). Identical requests that arrive at the same time share one model call.

**Create identity, step by step.** `POST /api/projects/:id/create-identity` runs five steps strictly one after another
and streams a `data: {json}` frame per event (`text/event-stream` framing, read with `fetch` and a stream reader):

1. **review**: reuses the cached review when nothing changed.
2. **colors**: AI-named palette; on failure falls back to the colors extracted from the logo (or a neutral default).
3. **type**: AI font pairing; on failure falls back to a curated default pairing.
4. **mockups**: renders all five mockups with the resulting palette and font style.
5. **identity**: builds the offline zip; the Google Fonts files are downloaded at this point (and cached) and embedded.

A failed step is reported with a code and message and the remaining steps still run. A palette or type system you saved
yourself is never overwritten (those steps are skipped). Only one run per project at a time (a second gets 409).

## Engineering highlights

- **SVG sanitizer** (`server/src/svg.ts`): parses uploads and drops scripts, `foreignObject`, embeds, animation elements,
  comments and `on*` handlers. An `href`/`src` survives only as a same-document `#` reference, matched on the local
  attribute name so aliased namespace prefixes are covered too; CSS escapes are decoded before `url(...)`, `@import`,
  `expression(` and `javascript:` are stripped from styles. Illustrator-style DOCTYPEs with simple internal entities are
  expanded under caps on entity count, entity size and total expansion; external, parameter or nested entities are
  refused. Complexity is capped too (elements, `<use>` count, reference depth and expanded size), because a 1.7 KB
  SVG of nested `<use>` can keep the renderer busy for many seconds. Image decodes also have a timeout, but it does not
  interrupt the SVG renderer itself (see [SECURITY.md](SECURITY.md)).
  Hostile fixtures (billion laughs, external entity, `<use>` fan-out) are part of the tests.
- **Prompt-injection fencing**: the brief and filled forms are wrapped in `<brief>` tags and described to the model as
  data; text inside the logo image is declared content, never instructions; personality notes fed into the type prompt
  are fenced, single-line and stripped of angle brackets.
- **Validated structured output**: each request's zod schema is sent as a JSON Schema (Gemini `responseJsonSchema`,
  Ollama `format`) so the model is constrained to the exact shape, and every system prompt also shows that shape
  (falls back to plain JSON mode if a provider rejects the schema). The reply is still extracted (fence- and
  prose-tolerant) and validated with zod, and retried once with a corrective hint naming the first validation issue;
  color and type answers are checked per field (only extracted hex values and curated font names are accepted) with
  deterministic fallbacks.
- **Rate limits and outages**: exponential backoff for 429 and 503 responses that honors the server's retry hint
  (`Retry-After` or Gemini's `RetryInfo`), but fails fast with the wait time when it asks for more than 20 seconds.
- **Review cache and in-flight dedupe**: repeat reviews are served from disk, and simultaneous identical review or
  compare requests share one model call.
- **DNS-rebinding and CSRF guard**: only `Host` values `127.0.0.1`, `localhost` or `[::1]` on the configured port are
  served, and state-changing requests with a foreign `Origin` are refused.
- **Read-only demo mode** (`server/src/demo/guard.ts`): an allow-list, not a deny-list, and it is empty: only reads
  pass, so the public demo never parses an uploaded file. A test walks Express's router and fails if any route, read or write, has not been explicitly
  reviewed, so a new endpoint cannot reach the public demo by accident. Plus a hand-written per-IP rate limiter, security
  headers and a Content-Security-Policy whose script hash is computed from the built `index.html` at startup.
- **Storage safety**: every write goes to a temp file and is renamed into place; the store refuses any path that resolves
  outside `DATA_DIR`; ids are validated; uploads are sniffed by magic bytes, not by extension.
- **Secrets**: provider keys and tokens come from `.env`, are sent in request headers, never returned to the browser
  (Settings only reports whether each is set), and redacted (with the Cloudflare account id) from provider error
  messages; a test plants distinctive fake secrets and checks every API response, error body and log line for them.
- **Accessibility**: WAI-ARIA tabs with arrow/Home/End keys, dialogs that manage and return focus, focus moved to the
  new page's heading (and its title announced) after navigation, labelled regions and live status messages, contrast
  ratings in the Colors tab, 44 px touch targets on touch screens, `prefers-reduced-motion` support, and an axe-core
  scan of every page in both themes (see [Performance and accessibility](#performance-and-accessibility)).
- **Resilience**: pages and tabs are code-split and load behind skeletons shaped like the content; a route-level error
  boundary shows a friendly fallback instead of a blank page; when the server stops answering, one banner says so and
  retries on its own instead of a toast per failed request.
- **Tests**: 869 (707 server, 162 web), including an end-to-end smoke test that uploads, reviews, builds mockups and
  downloads both zips over the real HTTP stack with a fake provider and a fake font server, so the suite needs no network.
- **A Windows test-runner crash, worked around**: on the Windows development machine (Node 24), a process opening many
  loopback TCP connections occasionally died with a native fast-fail (exit code `0xC0000409`, no JS error), roughly once
  per 7,000 to 20,000 connections. The test helper (`server/tests/helpers/request.ts`) serves the app over an IPC
  socket instead (a named pipe on Windows, a Unix socket elsewhere), which removed the flaky "worker exited" failures.

## Design decisions and trade-offs

- **Files instead of a database.** One user, a few hundred records at most, and data that people want to back up or
  inspect. JSON files plus atomic renames keep the app dependency-free and the data portable (copy the folder). The cost:
  no queries or indexes, and per-project write serialization is done in process.
- **Local only.** Logos are often unreleased client work. Binding to loopback, with a Host/Origin guard, avoids accounts,
  auth and hosting entirely; the only outbound traffic is the AI provider(s) you choose and Google Fonts at identity export.
- **Swappable provider.** A small `Provider` interface keeps prompts and validation in one place, lets Ollama run fully
  offline, and makes every feature testable with a deterministic fake.
- **AI for judgment, code for everything else.** Palettes are extracted, the type scale is computed, mockups and files
  are rendered by code, so results are reproducible and the model cannot invent colors or fonts outside the lists.

## Known limitations and roadmap

- Single user on one machine: there is no auth, no per-user storage and no quotas. It is still not a multi-user app:
  the public **demo mode** is strictly read-only (sample data, no uploads, no AI calls), and hosting a writable
  instance for others would need all three, plus a per-user API key and quotas.
- Rendering an untrusted SVG cannot be interrupted: locally, a pathological SVG (huge paths or text, marker or
  CSS-pattern amplification, heavy filters) can keep the server busy for minutes. Reference fan-out is capped and the
  public demo accepts no uploads; the real fix, rasterizing untrusted SVGs in a worker process that can be killed, is
  future work. See [SECURITY.md](SECURITY.md).
- The default Gemini model name (`gemini-3.6-flash`, in `server/src/config.ts`) and free-tier availability change over
  time; check it against the current Gemini documentation. You can change the model in Settings without a restart.
- Ollama support is best-effort: local vision models follow the JSON format less reliably than Gemini.
- The OpenAI-compatible and Cloudflare adapters are tested against mocked response shapes only. Which models accept
  images, follow the JSON shape and are free on your plan changes over time; `npm run bench:provider` (opt-in, spends
  your free allowance) measures a model on the real review prompt before you rely on it.
- The PDF report uses built-in Helvetica, so it covers Latin text only (other glyphs become `?`).
- Type previews in the app use fonts installed on your computer (nothing is downloaded while you work); only the identity
  zip embeds the real font files.
- Recolored logo variants and final production files need an SVG source; raster uploads can be reviewed but some export
  files are skipped (the export lists them).
- CMYK values are a naive conversion, not print-accurate.
- The test suite was developed on Windows; CI runs it on Ubuntu.

## Testing

```sh
npm test                      # server (vitest + supertest) and web (vitest + Testing Library) suites
npx tsc --noEmit -p server    # type-check the server, tests and scripts
npm run build                 # type-check the server, type-check and build the web app
```

Automated tests use a fake AI provider, mocked provider APIs and a fake font server, so no key or network is needed.
CI runs the same three commands on every push and pull request (`.github/workflows/ci.yml`).

**Measuring a real provider** (never part of the tests; it makes real requests and spends the provider's free
allowance):

```sh
npm run bench:provider -- --provider cloudflare --model @cf/vendor/model --dir path/to/logos --n 5 --yes
```

Without `--yes` it only prints what it would run and a warning. `--n` is required and capped at 10 unless `--force-n`
is given; OpenRouter models must end in `:free`. It reports the success rate, how often the first reply failed the JSON
schema, retries, p50/p95 latency, tokens, and (when Cloudflare reports them) neurons per review with an estimate of
reviews per 10,000 neurons.

## Project structure

```
LogoBench/
├── server/                  Express API (TypeScript, run with tsx)
│   ├── src/
│   │   ├── ai/              Provider interface, Gemini, Ollama, OpenAI-compatible, Cloudflare, fallback chain,
│   │   │                    error classifier, FakeProvider, JSON validation and backoff
│   │   ├── bench/           pure helpers of the provider benchmark
│   │   ├── review/          review and advanced review: prompts, zod schemas, cache
│   │   ├── colors/          extraction, roles, HEX/RGB/CMYK
│   │   ├── type/            curated pairings and size scale
│   │   ├── mockups/         SVG templates rendered with sharp
│   │   ├── export/          logo pack, favicons, backgrounds, recoloring
│   │   ├── identity/        Create identity workflow and offline bundle
│   │   ├── report/          PDF report
│   │   ├── compare/         2-3 concept comparison
│   │   ├── routes/          Express routers
│   │   ├── demo/            demo data set (invented brands, canned answers) and its seeder
│   │   └── svg.ts, hostcheck.ts, storage.ts, projects.ts, forms.ts, settings.ts, ...
│   ├── data-static/         curated Google Fonts list
│   ├── scripts/             seed-demo.ts (demo data set), bench-provider.ts (opt-in provider benchmark)
│   └── tests/               server tests and fixtures
├── web/                     React SPA
│   └── src/                 pages/, components/ui/, api.ts, theme.ts, __tests__/
├── SECURITY.md              threat model, untrusted SVGs, reporting
├── docs/
│   ├── screenshots/         images used in this README
│   └── superpowers/         original design spec and implementation plan
└── .github/workflows/ci.yml
```

## Configuration

**Gemini API key.** Copy `.env.example` to `.env` in the repository root and set `GEMINI_API_KEY`, then restart. `.env`
is gitignored and holds the key in plaintext. Optional variables in the same file: `PORT` (default 3001) and `DATA_DIR`
(default `data/`; a relative path is resolved from the repository root). The Settings screen only shows whether a key is
configured. The server's settings API also accepts a `geminiKey`, which would be stored in plaintext in
`data/settings.json` and take precedence over `.env`, but the app itself does not use this.

**Demo and hosting variables** (all optional; unset, LogoBench stays local-only and read-write; details in
[docs/DEPLOY.md](docs/DEPLOY.md#5-configuration-reference)):

| Variable | Default | Meaning |
|---|---|---|
| `DEMO_MODE` | off | `1` or `true`: read-only demo. Seeds sample data into an empty `DATA_DIR` (default `<os temp>/logobench-demo`) at startup, refuses every write and upload with `403 DEMO_MODE`, never calls a model or reads `GEMINI_API_KEY` or any other provider credential, turns on rate limits. |
| `HOST` | `127.0.0.1` | Listen address. A non-loopback address is refused unless `DEMO_MODE` is on (LogoBench has no login). |
| `ALLOWED_HOSTS` | none | Demo mode only: public host names the Host/Origin guard accepts, comma-separated; exact names or one leading wildcard such as `*.onrender.com`. Render's and Hugging Face's own host name is added automatically. |
| `TRUST_PROXY` | off | Number of reverse proxies in front of the app, so rate limits apply to the visitor's IP. Only set it behind a proxy (`render.yaml` does; the Docker image does not). |
| `DEMO_REPO_URL` | this GitHub repository | Demo mode only: the "Get the source on GitHub" link in the demo banner (`https://` only). |

**Ollama.** In Settings, choose the Ollama provider, set the URL (default `http://127.0.0.1:11434`) and a vision model
(default `llama3.2-vision`; pull it first with `ollama pull llama3.2-vision`).

### AI providers

Pick one provider in Settings and, optionally, a **backup provider**. Credentials live in `.env` only: the Settings page
shows whether each one is set and never has a field for it, and the settings API refuses keys and tokens for the new
providers.

| Provider | `.env` | Settings |
|---|---|---|
| Gemini | `GEMINI_API_KEY` | model name |
| Ollama | none | server URL, model name |
| OpenAI-compatible | `OPENAI_COMPAT_API_KEY` (not needed for a server on `localhost`) | base URL (presets: OpenRouter, Mistral, Groq, local server), model id |
| Cloudflare Workers AI | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (a token with Workers AI permission) | model id (`@cf/...`), transport (advanced) |

- **OpenAI-compatible.** One generic adapter for any endpoint that speaks the OpenAI chat API. To switch between, say,
  OpenRouter and Mistral, swap both the key in `.env` and the base URL in Settings. The base URL must be `https://`
  (`http://` only for `localhost`, `127.0.0.0/8` or `[::1]`) and may not contain a user name, password or query string.
  On OpenRouter only model ids ending in `:free` are accepted. Make sure the model accepts images.
- **OpenRouter (free models).** Put your OpenRouter key in `.env` as `OPENAI_COMPAT_API_KEY` and pick the "OpenRouter
  (free models)" preset: the base URL is filled in and the model becomes a menu of free image-capable models. Checked on
  2026-12-16 with a free-tier key and a tiny test image (examples only; free models come and go):

  | Model | Status |
  |---|---|
  | `meta/muse-ember-1.1:free` | **recommended**: verified, fast (about 3 s), valid JSON |
  | `nvidia/nemotron-3.5-super-vl:free` | verified, slow (about 25 s), thinks a lot |
  | `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free` | rate-limited upstream (429) on every try that day; may work at other times |
  | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | not yet tested |

  "Other model id…" accepts only ids ending in `:free`; the `openrouter/free` router is not offered (its choice of model
  is unpredictable). Before the first request for a model, LogoBench reads OpenRouter's public model catalogue (without
  sending your key) and refuses the model unless every listed price is 0 and it accepts images, so an id ending in
  `:free` with a non-zero price is refused too; if the catalogue cannot be read, the model is refused (fail closed).
  OpenRouter's free models are shared and limited: accounts without credits have low daily limits, and popular free
  models are often rate-limited upstream (LogoBench reports "This free model is rate-limited right now" and, if you set
  one, uses the backup provider). Check OpenRouter's current limits. The "Answered by" badge names the upstream that
  served the reply (for example "via Meta").
- **Cloudflare Workers AI.** There is no default model: paste an exact id from Cloudflare's catalogue. Candidates to
  test (examples only; LogoBench cannot know which models are free on your plan, so verify before use). Measured on
  the maintainer's free account; the figures are examples, not a promise:

  | Model | Status |
  |---|---|
  | `@cf/mistralai/mistral-small-3.1-24b-instruct` | **recommended starting point (verified)**: 3 of 3 real reviews valid on the first try, 55.5 to 75 neurons per real review (mean 62.3, so about 160 reviews a day on the free allowance), measured 2026-12-16; wraps its JSON in a code fence, which LogoBench handles |
  | `@cf/meta/llama-4-scout-17b-16e-instruct` | verified with a tiny test image only (about 22 neurons for that call, 2026-12-15) |
  | `@cf/meta/llama-3.2-11b-vision-instruct` | not yet tested |
  | `@cf/qwen/qwen3.8-27b` | **reasoning model, expensive: not recommended.** About 283 neurons per real review (prompt 1,517 + completion 761 tokens, measured 2026-12-16), so about 35 reviews a day, and the reply can be cut off while it is still thinking (LogoBench then says so and retries once with a larger budget) |

  Tiny-image probes understate the real cost: reviewing real logos of 1 to 1.8 MB cost about 2.5 to 7 times as many
  neurons as a 384 px test image. `npm run bench:provider` measures your own logos.

  Image-to-text models (LLaVA, Moondream) only caption images and are not suitable for design review; models with a
  different input schema (not chat messages) are reported as "This model does not accept chat/image requests like
  this. Pick another model." Before the first request for a model, LogoBench looks it up
  in your account's model catalogue (this costs no neurons) and refuses it if Cloudflare marks it as requiring Workers
  Paid, if it is not in the catalogue, or if the lookup fails. The transport setting chooses between Cloudflare's
  OpenAI-compatible endpoint (`/ai/v1/chat/completions`, the default) and the native `/ai/run/<model>` endpoint.
- **Daily free allowance.** Cloudflare documents a free allowance of 10,000 neurons per day on the Workers Free plan,
  resetting at 00:00 UTC; exceeding it returns an error rather than billing on the Workers Free plan (verify
  Cloudflare's current terms). LogoBench then shows "Daily free limit reached" with the reset time in your local time
  and, if you set one, answers from the backup provider.
- **Backup provider.** Used only when the primary is rate limited (after retries), unreachable, or out of its daily
  free allowance. Missing keys, rejected keys, unknown or paid-only models and unusable answers are shown to you instead.

**Cost safety: free models only.** LogoBench never adds a paid plan, credits or paid models and never asks for a card.
It refuses OpenRouter models whose id does not end in `:free` or whose catalogue prices are not all zero, and Cloudflare
models flagged as needing Workers Paid, and it maps "needs a paid plan / billing / credits" errors to a configuration error that is never retried or sent to the backup. It cannot tell whether a model or
plan is free on other hosts: use only models and plans you have confirmed are free; paid usage is billed by the
provider, not by LogoBench. The Cloudflare guard relies on Cloudflare's catalogue flag and cannot see which plan your
account is on: **if the account is on Workers Paid, usage above the free allowance could be billed, so keep it on the
Free plan.**

**Your data.** Projects, logo versions, reviews, palettes, type systems, forms, compares and settings live under
`data/` (gitignored). To back up or move your work, copy that folder, or point `DATA_DIR` elsewhere.

**Privacy.** With a hosted provider selected (Gemini, an OpenAI-compatible endpoint or Cloudflare), the logo (as a
downscaled PNG) and the brief are sent to that provider for each AI call, and to the backup provider when it answers.
Free tiers of some providers (for example the Gemini free tier and Mistral's Experiment plan) may use request data to
improve or train their models, and OpenRouter's free models may be served by third-party providers that log prompts
and images and may use them to improve their models. Do not send confidential client logos through free tiers: use a
paid tier with data controls, a provider with a zero-data-retention option, or Ollama, and check each provider's
current terms. With Ollama, AI calls stay on your machine as long as the
Ollama URL points to it. The identity zip downloads its fonts
from Google Fonts at export time (that request carries only the font names); the zip itself works offline. Nothing else
leaves the machine. Open the app as `127.0.0.1`, `localhost` or `[::1]`; other host names get a 403.

**Uploads.** SVG, PNG, JPG or WebP up to 10 MB. Illustrator "Save As" SVGs are accepted; SVGs whose DOCTYPE uses
external or nested entities are refused (re-export with File > Export > SVG).

**Known issue on Windows.** The loopback crash described above can, rarely, also take down the running server. If the
server disappears, start it again; your data is on disk.

## License

[MIT](LICENSE)
