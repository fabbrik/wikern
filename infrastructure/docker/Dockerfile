# Container image for the wikern Node services (Story 1.11).
#
# ── Why one Dockerfile for three services ──────────────────────────────────
#
# `api`, `worker` and `web` share a pnpm workspace, the same lockfile and almost
# all of their dependency graph. Three Dockerfiles would triple the maintenance
# and guarantee they drift. The service is selected at RUN time by APP, not at
# BUILD time, so all three run from one image and one digest — which also means
# a deployment cannot accidentally pair an api image with a stale worker image.
#
# ── No compile step, deliberately ──────────────────────────────────────────
#
# Node 24 strips TypeScript types natively, and this project relies on that
# everywhere already (`node src/main.ts`, `node --test tests/**/*.ts`). Adding a
# bundler here would introduce a second execution mode — bundled in production,
# stripped in development — and the failures that only appear in one of them.
# The trade is a slightly larger image, which is worth it for one execution mode.
#
# ── Why a bind mount was never going to be enough ──────────────────────────
#
# Until this file existed, every app service was `node:24-alpine` with
# `../..:/repo` mounted in. That works on a laptop and cannot work anywhere else:
# a remote cluster has no repository to mount. This is the prerequisite for
# deploying to any target at all.

# ── Stage 1: dependencies ──────────────────────────────────────────────────
#
# Separated from the source copy so a code change does not re-resolve the
# dependency graph. Only manifests are copied here, so this layer is cached
# until a package.json or the lockfile changes.

FROM node:24-alpine AS deps
WORKDIR /repo

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json          apps/api/
COPY apps/worker/package.json       apps/worker/
COPY apps/web/package.json          apps/web/
COPY packages/shared/package.json         packages/shared/
COPY packages/audit/package.json          packages/audit/
COPY packages/billing/package.json        packages/billing/
COPY packages/knowledge/package.json      packages/knowledge/
COPY packages/governance/package.json     packages/governance/
COPY packages/retrieval/package.json      packages/retrieval/
COPY packages/identity/package.json       packages/identity/
COPY packages/ingestion/package.json      packages/ingestion/
COPY packages/index/package.json          packages/index/
COPY packages/notification/package.json   packages/notification/
COPY packages/agent-platform/package.json packages/agent-platform/

# --frozen-lockfile: a deploy must install exactly what was tested. A lockfile
# drift in CI is a different dependency set reaching production than the one the
# suite ran against, which is the quiet version of an untested deploy.
RUN pnpm install --frozen-lockfile --prod=false

# ── Stage 2: runtime ───────────────────────────────────────────────────────

FROM node:24-alpine AS runtime
WORKDIR /repo

RUN corepack enable

# node:24-alpine ships a `node` user (uid 1000). Running as root in a container
# is the default nobody chose, and NFR-20's least privilege applies to the
# process as much as to the database role.
COPY --from=deps --chown=node:node /repo/node_modules ./node_modules
COPY --from=deps --chown=node:node /repo/apps ./apps
COPY --from=deps --chown=node:node /repo/packages ./packages

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY --chown=node:node apps ./apps
COPY --chown=node:node packages ./packages
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node infrastructure ./infrastructure

USER node

# Which service this container runs. Overridden per deployment.
#   api | worker | web
ENV APP=api
ENV NODE_ENV=production

# Not EXPOSEd as a fixed number: the port comes from config (PORT), and a
# hardcoded EXPOSE that disagrees with it is documentation that lies.

# exec form via sh -c so APP is expanded; `exec` replaces the shell so the Node
# process is PID 1 and receives SIGTERM directly. Without it, a graceful
# shutdown hook never runs and every deploy becomes a hard kill.
ENTRYPOINT ["sh", "-c", "exec pnpm --filter @wikern/app-${APP} start"]
