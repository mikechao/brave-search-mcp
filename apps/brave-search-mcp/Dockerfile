FROM node:23.11-alpine

WORKDIR /app

RUN npm install -g pnpm@12.23.0

# Build from the monorepo root so workspace packages resolve correctly.
COPY . /app

RUN --mount=type=cache,target=/app/.pnpm-store pnpm install --frozen-lockfile
RUN pnpm -C apps/brave-search-mcp build

WORKDIR /app/apps/brave-search-mcp

ENV NODE_ENV=production
EXPOSE 3001

ENTRYPOINT ["node", "dist/index.js"]
