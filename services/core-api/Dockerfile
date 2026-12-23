# Build from the repository root: docker build -f services/core-api/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY services/core-api/package.json services/core-api/
RUN pnpm install --frozen-lockfile --filter @apiforge/core-api
COPY services/core-api services/core-api
RUN pnpm --filter @apiforge/core-api build \
  && pnpm --filter @apiforge/core-api deploy --prod --legacy /out \
  && cp -r services/core-api/dist /out/dist

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules node_modules
COPY --from=build /out/dist dist
COPY --from=build /out/migrations migrations
USER 1000
EXPOSE 4000
CMD ["node", "dist/server.js"]
