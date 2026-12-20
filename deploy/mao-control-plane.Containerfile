ARG BASE_IMAGE=oven/bun:1.5.0

FROM ${BASE_IMAGE} AS build
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /app
COPY package.json bun.lock ./
COPY frontend/package.json frontend/package.json
RUN bun install --frozen-lockfile
COPY . .
RUN bun --bun run --cwd frontend build

FROM ${BASE_IMAGE}
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
RUN rm -f /usr/local/bun-node-fallback-bin/node && test -z "$(command -v node)"
WORKDIR /app
COPY --from=build /app /app
ENV FACTORY_ROOT=/var/lib/mao \
    FACTORY_DB_PATH=/var/lib/mao/factory.db \
    BUSINESS_DB_PATH=/var/lib/mao/factory.db \
    MAO_WEB_DIST=/app/frontend/dist \
    HOST=0.0.0.0 \
    PORT=3000
EXPOSE 3000
CMD ["bun", "run", "backend/src/index.ts"]
