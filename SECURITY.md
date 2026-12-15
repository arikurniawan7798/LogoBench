# Security

## Threat model

LogoBench is a **single-user, local** app. By default it listens on `127.0.0.1` only, and a Host/Origin guard refuses
DNS-rebinding and cross-site requests. It has no accounts, so anyone who can reach the server can use it fully. It is
not meant to be exposed to other people.

The one supported public deployment is the **read-only demo** (`DEMO_MODE=1`, see [docs/DEPLOY.md](docs/DEPLOY.md)):

- every request other than GET, HEAD and OPTIONS is refused with `403 DEMO_MODE` before any request body is read, so
  the demo **accepts no uploads** and never parses or renders a file sent by a visitor. A route-matrix test fails if a
  new route is added without being classified;
- no AI provider is ever called and `GEMINI_API_KEY` (or `.env`) is never read;
- heavy renders of the seeded sample logos are rate-limited per client and limited to 2 at a time (1 per client). A
  render keeps its slot until it finishes, even if the visitor disconnects;
- responses carry security headers and the SPA a strict Content-Security-Policy.

What the demo does not protect against: volumetric traffic (that is the host's job), and anything that requires
authentication (there is none).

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
