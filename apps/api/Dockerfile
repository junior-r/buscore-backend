# Build context: backend repo root (docker compose sets it).
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY apps/api apps/api
RUN pnpm --filter @buscore/api build

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --prod --filter @buscore/api --ignore-scripts
# Production deps without install scripts; rebuild only what needs native code / engines.
RUN pnpm --filter @buscore/api rebuild argon2 @prisma/engines prisma

FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
ENV NODE_ENV=production
# Same layout as the workspace: pnpm's node_modules are relative symlinks into /repo/node_modules.
WORKDIR /repo/apps/api
COPY --from=prod-deps /repo/node_modules /repo/node_modules
COPY --from=prod-deps /repo/apps/api/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
# Prisma CLI needs the schema, migrations and config: `node_modules/.bin/prisma migrate deploy`.
COPY apps/api/package.json apps/api/prisma.config.ts ./
COPY apps/api/prisma ./prisma
# Versioned LLM prompts (PROMPTS_DIR default: ../../prompts from the working directory).
COPY prompts /repo/prompts
USER 1000
EXPOSE 3000
CMD ["node", "dist/src/main.js"]
