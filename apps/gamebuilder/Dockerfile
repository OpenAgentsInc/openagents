# Slim workspace-scoped Cloud Run container for OpenAgents GameBuilder.
# Build from the monorepo root with:
#   docker build -f apps/gamebuilder/Dockerfile .
# Optional build arg `CONTENT_PACK_OVERLAY` copies a private game content-pack.json
# without baking proprietary IP into the public openagents repository.
FROM node:24-slim AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.14.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/effect-3d/package.json ./packages/effect-3d/
COPY packages/worlds/package.json ./packages/worlds/
COPY packages/ui/package.json ./packages/ui/
COPY packages/shared/package.json ./packages/shared/
COPY apps/gamebuilder/package.json ./apps/gamebuilder/

RUN pnpm install --filter @openagentsinc/gamebuilder... --no-frozen-lockfile

COPY packages/effect-3d ./packages/effect-3d
COPY packages/worlds ./packages/worlds
COPY packages/ui/styles ./packages/ui/styles
COPY apps/gamebuilder ./apps/gamebuilder

RUN pnpm --dir apps/gamebuilder build

FROM node:24-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV STATIC_DIR=/app/apps/gamebuilder/dist/web

# Only native Node runtime deps (`pg` and `ws`) are needed at runtime; all TS/Effect
# code is bundled cleanly into `dist/server/index.js` and `dist/web/`.
RUN npm init -y >/dev/null 2>&1 && npm pkg set type=module && npm install --omit=dev pg@8.23.1 ws@8.23.1 >/dev/null 2>&1

COPY --from=builder /app/apps/gamebuilder/dist ./apps/gamebuilder/dist

EXPOSE 8080
CMD ["node", "apps/gamebuilder/dist/server/index.js"]
