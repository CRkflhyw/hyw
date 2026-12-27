# 部署到 crkflry.me

目标：把**网页版 + 账号 / 云成绩服务**放到公网服务器 `crkflry.me`，玩家直接打开
<https://crkflry.me/> 就能玩；网页和 API 在同一个进程、同一个域名下，数据是 SQLite。

默认地址已经固定在项目里：

- 网页版：`https://crkflry.me/`
- API / 桌面版 / 手机版默认服务器：`https://crkflry.me/api`

## 前提

- 一台公网 Linux 服务器（有 root / sudo），把 `crkflry.me` 的 DNS A/AAAA 记录指到这台服务器；
- 能运行 Node **24+**，或者能装 Docker；
- 开放端口：有域名 + HTTPS 用 **80 / 443**；直接 HTTP 调试用 **8090**。

## 先构建网页

在**本地仓库**根目录：

```bash
npm run build:web
```

它会把第三方 `charts/Algebra.pez` 临时移走再构建，最后确认 `dist/assets/*.pez` 只有 `多呀2.0`。
构建完把 `dist/` 一起传到服务器（或者直接用仓库里的 Dockerfile 构建）。

## 方式 A：Docker（推荐）

服务器上装好 Docker / Compose，把仓库（至少 `Dockerfile`、`docker-compose.yml`、`deploy/`、
`server/`、`dist/`、`package.json`）传上去，然后：

```bash
# 有域名 + HTTPS（默认 HYW_DOMAIN=crkflry.me，Caddy 自动申请证书）
docker compose --profile https up -d --build

# 只开 HTTP 调试（http://服务器IP:8090/）
docker compose up -d --build
```

- 数据在 named volume `hyw-data` 里，容器重建不会丢；
- **邮件验证码不需要额外配置**：`server/mail.json` 如果在本机存在，会随 `server/` 一起复制进镜像并自动读取；
  QQ / Foxmail 邮箱只需要 `user` + `pass`（授权码），`smtp.qq.com:465`、SSL、`from` 已经内置；
  没有 `server/mail.json` 时才需要用 `HYW_SMTP_*` 环境变量（或在 `server/mail.example.json` 基础上新建）；
- HTTPS 模式用 Caddy 反代 `hyw:8090`，自动续期证书；记得把 `crkflry.me` 的 A/AAAA 记录指到服务器；
- 如果只用 Caddy，建议防火墙只放行 80/443，把 8090 关掉（compose 里仍映射了 8090，按需删掉）。

## 方式 B：systemd + Node 24

```bash
# 服务器上：装 Node 24（示例用 NodeSource，按你的发行版来）
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs

sudo useradd --system --home /opt/hyw --shell /usr/sbin/nologin hyw
sudo mkdir -p /opt/hyw /var/lib/hyw
# 把本地的 server/（连同 server/mail.json）、dist/、package.json 传到 /opt/hyw
sudo chown -R hyw:hyw /opt/hyw /var/lib/hyw
sudo cp deploy/hyw.service /etc/systemd/system/hyw.service
sudo systemctl daemon-reload
sudo systemctl enable --now hyw
```

- 默认会自动读取 `/opt/hyw/server/mail.json`，不需要另外配置 mail 路径（放在别处时用 `HYW_MAIL_CONFIG`）；
- 用 Caddy / Nginx 把 `crkflry.me` 反代到 `127.0.0.1:8090`（和 Docker 版同一个思路）；
- 日志：`journalctl -u hyw -f`。

## 数据迁移

### 从旧 JSON（最简单）

把本地 `server/data.json` 放到服务器对应位置（Docker 是 `/data/data.json`，systemd 是
`/var/lib/hyw/data.json`），首次启动会自动导入成 `data.db`，旧 JSON 原样保留。

### 从本地 SQLite

本地服务运行时直接拷 `data.db` 可能漏掉 WAL 里的最新写入。先做一个一致性备份：

```bash
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('server/data.db');db.exec(\"VACUUM INTO 'hyw-backup.db'\");db.close()"
```

把 `hyw-backup.db` 传到服务器作为 `data.db`（Docker 放进 `hyw-data` volume，systemd 放
`/var/lib/hyw/data.db`）。迁移后核对 `/api/health` 的 `users` 数字，并用一个老账号登录确认成绩还在。

## 验证清单

```bash
curl https://crkflry.me/api/health          # ok=true, version=3.1.6
curl -I https://crkflry.me/                 # 200，text/html
```

浏览器打开 <https://crkflry.me/> → 注册 / 登录（验证码自动发到 QQ 邮箱）→ 上传成绩 → 刷新后还在；
旧账号用原用户名登录 → 账号页绑定邮箱 → 退出后用邮箱登录；
忘记密码点一下也能收到 6 位验证码。
