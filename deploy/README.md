# 公网部署（不再依赖内网穿透）

目标：把**网页版 + 账号 / 云成绩服务**放到一台公网服务器上，玩家直接打开地址就能用，
不用本机常驻、不用内网穿透、不用 VPN。

网页和 API 在同一个进程、同一个域名下，所以不需要处理跨域；数据是 SQLite，
账号、会话、成绩、密码重置都在这一个 `data.db` 里。

## 前提

- 一台公网 Linux 服务器（有 root / sudo）；
- 能运行 Node **24+**，或者能装 Docker；
- 开放端口：直接 HTTP 用 **8090**；有域名 + HTTPS 用 **80 / 443**；
- 域名可选。有域名的话 Caddy 会自动申请 Let's Encrypt 证书。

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
# 直接 HTTP，访问 http://服务器IP:8090/
docker compose up -d --build

# 有域名 + HTTPS：先写 .env
echo 'HYW_DOMAIN=hyw.example.com' > .env
docker compose --profile https up -d --build
```

- 数据在 named volume `hyw-data` 里，容器重建不会丢；
- 发信配置：把 `server/mail.example.json` 复制成 `server/mail.json` 填好，
  然后取消 `docker-compose.yml` 里那行注释；或者直接写 `HYW_SMTP_*` 环境变量；
- HTTPS 模式用 Caddy 反代 `hyw:8090`，证书自动续期；记得把域名的 A/AAAA 记录指到服务器；
- 如果只用 Caddy，建议防火墙只放行 80/443，把 8090 关掉（compose 里仍映射了 8090，按需删掉）。

## 方式 B：systemd + Node 24

```bash
# 服务器上：装 Node 24（示例用 NodeSource，按你的发行版来）
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs

sudo useradd --system --home /opt/hyw --shell /usr/sbin/nologin hyw
sudo mkdir -p /opt/hyw /var/lib/hyw /etc/hyw
# 把本地的 server/、dist/、package.json 传到 /opt/hyw
sudo chown -R hyw:hyw /opt/hyw /var/lib/hyw
sudo cp deploy/hyw.service /etc/systemd/system/hyw.service
sudo systemctl daemon-reload
sudo systemctl enable --now hyw
```

- 用 `http://服务器IP:8090/` 直接访问；
- 有域名/HTTPS 的话，用 Caddy / Nginx 反代到 `127.0.0.1:8090`（和 Docker 版同一个思路）；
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

## 域名 / 客户端地址

- 网页版：和 API 同源，页面里的 `location.origin + /api`，不用改；
- 桌面版 / 手机版：在「设置 → 服务器地址」填 `https://你的域名`（没有 HTTPS 就填
  `http://服务器IP:8090`）；
- 以后打新包时构建设 `VITE_HYW_API=https://你的域名/api`，安装后默认就连新服务器；
- 旧的隧道入口可以继续留着给老客户端和 Minecraft 用，但新网页不再经过它；
  确认所有客户端都切到新地址后，再考虑停掉旧隧道的 HTTP / 账号部分。

### 切换完成后停掉旧的内网穿透入口

新站验证无误、并且确认不再需要旧入口后，在**旧电脑**上执行：

```powershell
Stop-ScheduledTask -TaskName hyw-public-server
# 旧隧道任务按实际名字停（Get-ScheduledTask | Where-Object TaskName -like 'hyw-*' 查一下）
Stop-ScheduledTask -TaskName <旧隧道任务名>
```

旧隧道任务同时承载 Minecraft 的 25565 隧道；停之前确认 Minecraft 那边不再需要这个入口。
以后想彻底删除开机任务，再用 `Unregister-ScheduledTask ... -Confirm:$false`。
新网页和新 API 都在公网服务器上，不依赖这两个任务。

## 验证清单

```bash
curl http://服务器IP:8090/api/health          # ok=true, version=3.0.8
curl -I http://服务器IP:8090/                 # 200，text/html
```

浏览器打开网页 → 注册 / 登录 → 上传成绩 → 刷新后还在；
旧账号用原用户名登录 → 账号页绑定邮箱 → 退出后用邮箱登录；
配置 SMTP 后点「忘记密码」能收到验证码。
