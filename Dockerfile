# Single-container demo (Render): Fastify serves both the RPCs and the built Angular app.
# For the two-container setup with nginx see docker-compose.yml.
FROM node:24-alpine AS build
ENV HUSKY=0
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @gavel/api... --filter @gavel/web... --filter gavel \
 && pnpm -F @gavel/api -F @gavel/web build \
 && pnpm deploy --filter @gavel/api --prod --legacy /out

FROM node:24-alpine
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 WEB_ROOT=/app/public
WORKDIR /app
COPY --from=build /out .
COPY --from=build /repo/apps/web/dist/web/browser ./public
EXPOSE 8080
USER node
CMD ["node", "dist/main.js"]
