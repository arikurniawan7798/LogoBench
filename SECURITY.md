# Security

## Threat model

LogoBench is a **single-user, local** app. By default it listens on `127.0.0.1` only, and a Host/Origin guard refuses
DNS-rebinding and cross-site requests. It has no accounts, so anyone who can reach the server can use it fully. It is
not meant to be exposed to other people.

The one supported public deployment is the **read-only demo** (`DEMO_MODE=1`, see [docs/DEPLOY.md](docs/DEPLOY.md)):

- every request other than GET, HEAD and OPTIONS is refused with `403 DEMO_MODE` before any request body is read, so
  the demo **accepts no uploads** and never parses or renders a file sent by a visitor. A route-matrix test fails if a
  new route is added without being classified;
- no AI provider is ever called and no provider credential (`GEMINI_API_KEY`, `OPENAI_COMPAT_API_KEY`,
  `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`) or `.env` is ever read; the settings it reports are fixed;
- heavy renders of the seeded sample logos are rate-limited per client and limited to 2 at a time (1 per client). A
  render keeps its slot until it finishes, even if the visitor disconnects;
- responses carry security headers and the SPA a strict Content-Security-Policy.

What the demo does not protect against: volumetric traffic (that is the host's job), and anything that requires
authentication (there is none).

## AI provider credentials and the OpenAI-compatible base URL (local mode)

- Keys, tokens and account ids come from the server's `.env` only. The settings API refuses them for the
  OpenAI-compatible and Cloudflare providers and only ever reports whether each is set. Error messages from providers
  are scrubbed of the key, the token and the Cloudflare account id before they reach the browser or the log.
- The OpenAI-compatible **base URL is user-configurable**, so the server will POST the logo and the key to whatever
  URL is saved in Settings (a server-side request the browser asks for). That is acceptable for a single-user app on
  loopback: whoever can change Settings already controls the machine's `.env`. The URL is still validated: `https://`
  only (`http://` only for `localhost`, `127.0.0.0/8` and `[::1]`), no embedded user name or password, no query string or
  fragment, and redirects are not followed, so a key cannot be smuggled to another host through a redirect. In the
  public demo the URL cannot be changed (settings are fixed and every write is refused) and no provider is ever called.
- Cloudflare model ids are checked against a strict `@cf/vendor/model` pattern before they are put into the request
  path, and the account id must be letters and digits only.

## Cost safety (free models only)

LogoBench never adds a paid plan, credits or paid models and never asks for a card. OpenRouter model ids must end in
`:free`, and before first use the model is looked up in OpenRouter's public catalogue (the request carries no key) and
refused unless every listed price is zero and it accepts images, or when the lookup fails (fail closed); Cloudflare models
are looked up in the account's model catalogue before first use and refused when flagged `require_workers_paid`, when
missing, or when the lookup fails (fail closed); "needs a paid plan / billing / credits" answers become a configuration
error that is never retried and never sent to the backup provider. The Cloudflare guard relies on Cloudflare's catalogue
flag and cannot see the account's plan: Cloudflare documents that the Workers Free plan answers with an error once the
daily 10,000-neuron allowance is used, rather than billing (verify current terms), but **an account on Workers Paid could
be billed for usage above the free allowance, so keep the account on the Free plan.** For other OpenAI-compatible hosts
LogoBench cannot tell whether a model or plan is free; paid usage is billed by the provider, not by LogoBench.

## Untrusted SVGs (local mode)

Uploaded SVGs are sanitized (scripts, external references, event handlers, unsafe CSS and DOCTYPE tricks removed) and
checked for reference amplification (`<use>` count, reference depth, expanded size, cycles) before rendering. That does
**not** make rendering bounded. SVGs are rasterized by librsvg inside the server process (through sharp), and a render
in progress **cannot be interrupted**: sharp's timeout is checked between libvips work units, not inside librsvg. A
pathological SVG can therefore keep a worker thread (and the CPU) busy for minutes on your own machine. The public
demo is not exposed to this, because it accepts no uploads.

The proper fix is to rasterize untrusted SVGs in a separate worker process with a hard time and memory limit that
can be killed. That is future work.

Shapes found in review that still render slowly locally, for reuse by future hardening tests:

1. **CSS-driven pattern amplification**: about 10 nested `<pattern>`s, each painting 4 shapes filled with the pattern
   below it, with the `fill:url(#...)` references inside a `<style>` element instead of attributes.
2. **Marker chains**: a path with a few hundred vertices whose `marker-mid` is a marker containing the same kind of path
   with its own `marker-mid`, nested 2 to 4 levels.
3. **One huge path**: a single `<path>` with about 150,000 line segments and a thin, round-joined stroke.
4. **Huge text**: about 1.8 MB of glyphs in a single `<text>` element.
5. **Dash amplification**: a long path stroked with a tiny `stroke-dasharray` (for example `0.0001`).

Related: long filter chains (thousands of `feGaussianBlur` primitives) and extreme filter parameters (`feTurbulence`
with a huge `numOctaves`, `feMorphology` with a huge radius).

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for this repository (Security tab, "Report a vulnerability"). If it
is not available, open an issue that describes the impact without exploit details, and the maintainer will follow up.
