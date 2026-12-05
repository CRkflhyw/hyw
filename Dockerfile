# 公网部署用：网页 + 账号 / 成绩服务跑在同一个容器里。
# 构建前先在仓库根目录跑 `npm run build:web`（会把第三方 Algebra 排除掉）。
FROM node:24-slim

ENV NODE_ENV=production \
    HYW_HOST=0.0.0.0 \
    HYW_PORT=8090 \
    HYW_DB=/data/data.db \
    HYW_STATIC_DIR=/app/dist

WORKDIR /app
COPY server ./server
COPY dist ./dist
COPY package.json ./package.json

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8090/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/index.mjs"]
