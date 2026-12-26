# 实验性部署方案（正式部署以 PM2 为准，见 README）
# Node Debian slim + 默认 SQLite（挂载 /app/.data）；PostgreSQL 用 docker-compose.postgres.yml overlay。
FROM golang:1.24-bookworm AS speedtest-builder

WORKDIR /src/tools/speedtest
COPY tools/speedtest/go.mod tools/speedtest/go.sum ./
RUN go mod download
COPY tools/speedtest ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/homeops-speedtest .

FROM node:24-bookworm-slim

WORKDIR /app

# Samba 运行依赖（SMB 备份上传目标）
RUN apt-get update \
    && apt-get install -y --no-install-recommends libsmbclient openssh-client ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@10

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/openhome-3d/package.json ./packages/openhome-3d/package.json
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile

COPY . .

RUN pnpm run build
COPY --from=speedtest-builder /out/homeops-speedtest /app/build/homeops-speedtest

ENV NODE_ENV=production
ENV DATABASE_PROVIDER=sqlite
ENV DATABASE_URL=file:/app/.data/homeops.db
ENV SPEEDTEST_HELPER_BIN=/app/build/homeops-speedtest
ENV PORT=9999
EXPOSE 9999

# 部署前置检查（校验 provider → 强制安全备份 → migrate deploy）后启动
CMD ["sh", "-c", "node scripts/deploy-check.mjs && pnpm start"]
