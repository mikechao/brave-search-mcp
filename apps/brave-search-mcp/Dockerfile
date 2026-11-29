FROM node:24-alpine AS build

WORKDIR /app

RUN npm install -g pnpm@12.23.0

# Build from the monorepo root so workspace packages resolve correctly.
COPY . /app

RUN --mount=type=cache,target=/app/.pnpm-store pnpm install --frozen-lockfile
RUN pnpm -C apps/brave-search-mcp build

FROM node:24-alpine AS runtime

WORKDIR /app/apps/brave-search-mcp
COPY --from=build /app/apps/brave-search-mcp/dist ./dist

ENV NODE_ENV=production
EXPOSE 3001

ENTRYPOINT ["node", "dist/index.js"]
