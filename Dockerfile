# LogoBench read-only public demo (DEMO_MODE): sample data seeded at boot, no AI calls, no writes.
# Build:  docker build -t logobench-demo .
# Run:    docker run --rm -p 8080:8080 logobench-demo      then open http://localhost:8080
# See docs/DEPLOY.md. Never pass GEMINI_API_KEY to this image: demo mode ignores it anyway.

# ---- build: install everything and build the web app ----
FROM node:22-bookworm-slim AS build
WORKDIR /app
# Dependency layer, cached until a package file changes.
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN npm ci --no-audit --no-fund
COPY web web
RUN npm run build -w web

# ---- runtime: server production dependencies (tsx, which runs the TypeScript sources, is one), sources, web build ----
FROM node:22-bookworm-slim AS runtime
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
# Only the server workspace, without devDependencies.
RUN npm ci --omit=dev --no-audit --no-fund --workspace server --include-workspace-root=false \
    && npm cache clean --force
# UV_THREADPOOL_SIZE=8: renders use at most 2 libuv threads (2 render slots, one libvips thread each in demo mode),
# so file and static I/O always find free threads.
# Set after the install. TRUST_PROXY is deliberately NOT set here: behind a reverse proxy the platform sets it (see
# render.yaml); on a plain `docker run` it must stay unset, or clients could choose their own rate-limit key with
# X-Forwarded-For.
ENV NODE_ENV=production \
    DEMO_MODE=1 \
    HOST=0.0.0.0 \
    PORT=8080 \
    UV_THREADPOOL_SIZE=8
COPY server/src server/src
COPY server/data-static server/data-static
COPY server/tsconfig.json server/tsconfig.json
COPY --from=build /app/web/dist web/dist
# Run as the unprivileged "node" user from the base image; the demo writes only to its temp data dir.
USER node
EXPOSE 8080
# 503 while the sample data is being seeded, 200 once ready (the demo answers health on any Host).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
WORKDIR /app/server
CMD ["node", "--import", "tsx", "src/index.ts", "--serve-web"]
