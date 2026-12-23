# Build from the repository root: docker build -f services/runner/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY services/runner/package.json services/runner/
RUN pnpm install --frozen-lockfile --filter @apiforge/runner
COPY services/runner services/runner
RUN pnpm --filter @apiforge/runner build \
  && pnpm --filter @apiforge/runner deploy --prod --legacy /out \
  && cp -r services/runner/dist /out/dist

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules node_modules
COPY --from=build /out/dist dist
USER 1000
EXPOSE 4001
CMD ["node", "dist/server.js"]
