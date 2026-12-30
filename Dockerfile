FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS api
WORKDIR /src
ENV CGO_ENABLED=0
ARG GOPROXY=https://goproxy.cn|https://proxy.golang.org|direct
COPY cloud-functions/go.mod cloud-functions/go.sum ./
RUN go mod download
COPY cloud-functions/ ./
RUN --mount=type=cache,target=/root/.cache/go-build \
    go test ./... && go build -trimpath -ldflags="-s -w" -o /native/api .
ARG TARGETARCH
RUN --mount=type=cache,target=/root/.cache/go-build \
    GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /target/api .

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY tsconfig.json edgeone.json index.html middleware.js ./
COPY scripts/ scripts/
COPY skills/dev-stats-agent/ skills/dev-stats-agent/
COPY agents/ agents/
COPY public/ public/
COPY src/ src/
COPY server/ server/
RUN npm run typecheck && npm run build && npm run build:server
COPY test/ test/
COPY --from=api /native/api dist-runtime/api
RUN node --test test/*.test.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ARG VERSION=dev
ARG REVISION=dev
LABEL org.opencontainers.image.version=$VERSION org.opencontainers.image.revision=$REVISION
ENV NODE_ENV=production PORT=8080 APP_VERSION=$VERSION
COPY --from=api /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=api /target/api bin/api
COPY --from=build /app/dist-runtime/server.cjs server.cjs
COPY --from=build /app/server/github-tunnel.mjs /app/server/healthcheck.mjs ./
COPY --from=build /app/dist/ dist/
RUN install -d -m 0700 -o node -g node /app/data /app/egress
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "healthcheck.mjs"]
CMD ["node", "server.cjs"]
