# 服务器部署和日常运维（自托管，2026-12 起）

2026-12 起，生产不在 Railway 上了，跑在一台自己的服务器上（Ubuntu 24.04，2 核 8G），地址 `https://ads.clinkai.app`。同一台机器上还有别的产品；服务器的底座（SSH、防火墙、Docker、最前面的 Caddy、每日备份、硬盘检查）由另外的运维仓库管，不在这里。这份说明只管 MarketAI 自己。

文件都在 [`deploy/vps/`](../../deploy/vps/)。一次性的搬家步骤见 [`deploy/vps/README.md`](../../deploy/vps/README.md)。

## 布局

| 服务 | 是什么 | 网络 |
|---|---|---|
| `web` | Next.js 控制面和 BFF，端口 4002 | 产品自己的 `internal`，加上共用的 `edge`（别名 `ads-web`）。最前面的 Caddy 只认这个别名 |
| `api` | FastAPI，端口 8000 | 只在 `internal` |
| `worker` | 后台任务，并发 1 | 只在 `internal` |
| `postgres` | PostgreSQL 16（和 CI 一样；Railway 上原来是 18，搬家时用纯 SQL 导过来）：`marketai_control`、`marketai_domain` | 只在 `internal`，数据在卷 `ads_pgdata` |
| `release` | 一次性：发布前备份、Prisma 和 Alembic 迁移、角色收敛、桶探测和跨域规则 | 只在 `internal` |
| `dispatcher` | 一次性：派发授权，宿主机定时器 `clinkai-ads-dispatch.timer` 每 5 分钟起一次 | 只在 `internal` |

- 任何服务都**不映射端口**。从外面只能连到 Caddy 的 80、443（和 SSH 22）。
- 镜像沿用 `deploy/railway/` 和 `deploy/release/` 的 Dockerfile，在服务器上打包，不用镜像仓库。
- 用户上传的文件在 Cloudflare R2 的桶 `clinkai-ads-files` 里（适配器 `s3_versionless`），不在服务器硬盘上。

服务器上的目录 `/srv/ads`：

| 位置 | 放什么 |
|---|---|
| `src/` | 代码（只读部署密钥拉的），compose 文件在 `src/deploy/vps/compose.yml` |
| `web.env`、`api.env`、`worker.env`、`dispatcher.env`、`release.env`、`postgres.env` | 各服务自己的环境变量，权限 600。哪个服务能拿什么，照 `deploy/railway/env/*.env.contract` |
| `r2.env` | R2 桶的令牌，只给 `api`、`worker`、`release` |
| `build.env` | 打包时写进网页的 `NEXT_PUBLIC_*`（存储地址、新开头开关）和 `ADS_DOMAIN` |
| `backup.sh` | 每日备份钩子（`deploy/vps/backup-hook.sh` 的副本） |

`NEXTAUTH_SECRET`、`MFA_ENCRYPTION_KEY`、`DELEGATED_SIGNING_KEY_ENCRYPTION_KEY`、授权签名密钥、`MARKETAI_CREDENTIAL_LOCAL_KMS_SECRET`、`MARKETAI_TENANT_CONTEXT_SECRET` **不能换**：换了的话登录、MFA、已经签过的东西、用户填的密钥都会失效。这些文件每天跟着数据库一起加密备份到 R2。

下面的命令都在服务器上用 `deploy` 用户运行（`ssh deploy@<服务器>`）。`c` 是 `/srv/ads/src/deploy/vps/compose.sh` 的简写：

```bash
alias c=/srv/ads/src/deploy/vps/compose.sh
```

## 部署

**合并到 main 不会自动部署了。**合并以后在服务器上运行：

```bash
/srv/ads/src/deploy/vps/deploy.sh
```

它会：拉 `origin/main` → 用 `check_env.py` 对照合同检查每个服务的 env 文件（只打印变量名）→ 等服务器上别的打包跑完 → 一个一个打包（release、api、worker、web）→ 起数据库、跑 Release → 用新镜像重启 web、api、worker。Release 失败就停在那里，正在跑的服务还是旧的。打包大约要 15–25 分钟，Release 和重启 1–2 分钟。

- 部署别的提交：`deploy.sh <提交或分支>`，比如 `deploy.sh origin/claude/issue-123-x`。
- 停机窗口前先打包：`deploy.sh --build-only`，不动正在跑的服务。
- 改了 `build.env` 里的 `NEXT_PUBLIC_*`，一定要重新打包 web（`deploy.sh`），光重启没用。

## 看状态和日志

```bash
c ps
c logs --tail 200 web          # 也可以是 api、worker、postgres
c logs -f worker               # 跟着看
systemctl list-timers 'clinkai-*'
journalctl -u clinkai-ads-dispatch -n 50 --no-pager      # 派发授权最近几次
```

健康检查：`c exec api curl -sf localhost:8000/api/health/ready`，`c exec web curl -sf localhost:4002/api/readiness`。从外面：

```bash
WEB_URL=https://ads.clinkai.app PROBE_HOST=ads.clinkai.app ./deploy/railway/validate-live.sh
```

## 重启

```bash
c restart web                  # api、worker 同理
c up -d --wait web api worker  # 改了 env 文件以后用这个：会按新的 env 重建容器
```

Worker 收到停止信号后会先把手上的任务做完（最多 300 秒），所以停它可能要几分钟，别强杀。

## 改密钥和配置

- 改某个 env 文件：`nano /srv/ads/api.env`（改完 `chmod 600`），再 `c up -d --wait api`。改之前想清楚上面那几个「不能换」的。
- R2 令牌换新的：在自己的终端运行 `ssh -t deploy@<服务器> bash /srv/ads/src/deploy/vps/set-r2.sh`，粘贴（不显示），然后 `c up -d --wait api worker`。
- R2 令牌只给 `clinkai-ads-files` 这一个桶的对象读写权限（Object Read & Write），改不了桶的设置。浏览器直接上传、下载要用的跨域规则（CORS）是在 Cloudflare 面板里给桶配好的一次性设置（R2 → `clinkai-ads-files` → Settings → CORS Policy），内容是：

  ```json
  [
    {
      "AllowedOrigins": ["https://ads.clinkai.app"],
      "AllowedMethods": ["GET", "HEAD", "PUT"],
      "AllowedHeaders": ["*"],
      "ExposeHeaders": ["ETag"],
      "MaxAgeSeconds": 3000
    }
  ]
  ```

  所以 `release.env` 里是 `MARKETAI_BLOB_STORE_BROWSER_CORS=verify`：Release 不写这条规则，而是像浏览器那样发预检请求（上传的 PUT、下载的 GET）来核对；规则没了或者不对，Release 就停下。网站地址变了，要先在面板里改这条规则。
- 发信的 key 换新的：见下面的「发信」。
- 检查所有 env 文件是不是还符合合同：`python3 /srv/ads/src/deploy/vps/check_env.py`。

## 发信

网页（`web`）自己发邮件：工作区邀请、账号被锁的通知、MFA 找回的确认信，还有验证邮箱、重置密码。发信走 Resend 的 SMTP 中继，2026-12-03 开通。在那之前 `SMTP_*` 一直是空的（Railway 上也是）：`web/lib/email/sendEmail.ts` 看到 `SMTP_HOST` 是空的就什么都不发，界面却照样说邀请已经发出。

| `web.env` 里的变量 | 值 |
|---|---|
| `SMTP_HOST` | `smtp.resend.com` |
| `SMTP_PORT` | `587` |
| `SMTP_USER` | `resend` |
| `SMTP_PASSWORD` | Resend 的 API key：权限只开发信（Sending access），域名只选 `clinkai.app` |
| `SMTP_FROM` | `ClinkAI Ads <noreply@clinkai.app>` |

- 端口只能用 587：`sendEmail.ts` 写死了 `secure: false`，先明文连上，再用 STARTTLS 加密。465 一连上就要 TLS，接不上。服务器往外的 25 端口被云厂商封了。
- `clinkai.app` 的 DMARC 是 `p=reject`：没有签名的信，收件方直接退回。所以 Cloudflare 的 DNS 里加了 Resend 给的三条记录（都是「仅 DNS」，不能开代理）：`resend._domainkey` 的 TXT（DKIM 公钥），`send` → `send.forge.rmta.net` 和 `rsend` → `rsend.forge.rmta.net` 两条 CNAME（SPF 和退信靠它们）。Resend 还建议在根域名加一条 MX 用来收信，没加：这里只发不收。Resend 面板 Domains 里 `clinkai.app` 是 Verified 才发得出去。这三条记录删了或改了，信就会被退。
- 用的是 Resend 的免费版：每天 100 封、每月 3000 封，最多 3 个域名（这个账号里还有别的产品的域名）。超了当天就发不出去，要升级或者换账号。
- 设置或换 key：先在 Resend 面板 API Keys 里新建一个（Sending access，域名 `clinkai.app`），再在自己的终端运行

  ```bash
  ssh -t deploy@<服务器> python3 /srv/ads/src/deploy/vps/set_smtp.py
  ```

  它问主机、端口、用户名、寄件人（回车沿用方括号里的值）和 key（不显示）。写之前先连上 Resend、用 STARTTLS 登录一次，登录不成功就什么都不写。成功了只改 `web.env` 里 `SMTP_*` 这几行，权限还是 600，然后跑一遍 `check_env.py`。只打印变量名，不打印值。最后 `c up -d --wait web`，只重建 web。确认新 key 发得出信，再到 Resend 里删掉旧的。
- 看信发没发出去：Resend 面板 Emails 里每封信有状态（Delivered、Bounced 等）。发信失败时，邀请那一步会报错，但邀请记录已经建了；再邀请同一个地址会提示已经有邀请，要先撤销那条再邀请。

## 定时任务

| 名字 | 做什么 | 看 |
|---|---|---|
| `clinkai-ads-dispatch.timer` | 每 5 分钟派发一次授权（`npm run ops:dispatch-entitlements`）。上一次没跑完，这一次就跳过 | `journalctl -u clinkai-ads-dispatch` |
| `clinkai-backup.timer`（底座的） | 每天东京时间凌晨 3 点（服务器时钟是北京时间 2 点），调用 `/srv/ads/backup.sh` 导出两个库，连同 env 文件和站点文件加密后传到 R2 的 `clinkai-backups`，留 30 天 | `journalctl -u clinkai-backup` |

重装派发定时器或备份钩子：`/srv/ads/src/deploy/vps/install.sh timer`、`install.sh hook`；`install.sh status` 看装了什么。

## 回滚

- **代码**：每次部署前，被替换的镜像留着 `:previous` 标签。只回代码（这次没加数据库迁移）时：

  ```bash
  for i in ads-web ads-api ads-worker; do docker image tag $i:previous $i:latest; done
  c up -d --wait web api worker
  ```

- **数据库**只往前修，不回滚，见 [forward-rollback-procedure.md](forward-rollback-procedure.md)。每次 Release 之前会先导出两个库，存进 R2 桶的 `committed/platform-release-backups/`。

  注意版本：服务器上的数据库是 PostgreSQL 16，Release 镜像里的 `pg_dump`、`pg_restore` 是 18。所以 Release 之前的那份备份只有 18 的 `pg_restore` 读得了，而它往 16 里恢复时会多发一句 `SET transaction_timeout`，16 不认识，报一个错。用它恢复时不要加 `--exit-on-error`，并核对只有这一个错（`errors ignored on restore: 1`）。每天凌晨的备份是用 16 的 `pg_dump` 导的，没有这个问题，`restore-backup.sh` 也是用 16 的 `pg_restore` 恢复。

## 从备份恢复

每天的备份在 R2 的 `clinkai-backups` 桶里，按天一个加密包，包里是两个库的 `.dump` 和 `_config/`（这几个 env 文件和站点文件）。机器整台坏了的话，先照服务器底座的恢复手册装好新机器、拉下备份（底座的 `fetch.sh`，要 age 私钥），东西会在 `/srv/backups/restore/<时间>/ads/`。然后：

1. 把 env 文件放回去：

   ```bash
   cp -p /srv/backups/restore/*/ads/_config/*.env /srv/ads/ && chmod 600 /srv/ads/*.env
   ```

2. 打包：`/srv/ads/src/deploy/vps/deploy.sh --build-only`
3. 恢复两个库（起数据库 → 建角色和空库 → 以 owner 身份导入 → 收敛权限 → 数行数）：

   ```bash
   /srv/ads/src/deploy/vps/restore-backup.sh /srv/backups/restore/<时间>/ads
   ```

   库已经存在的话它会拒绝；确定要覆盖，加 `--replace`。
4. 起服务、装钩子和定时器：

   ```bash
   /srv/ads/src/deploy/vps/deploy.sh --no-pull
   /srv/ads/src/deploy/vps/install.sh hook
   /srv/ads/src/deploy/vps/install.sh timer
   ```

5. DNS 指过来以后放站点文件：`/srv/ads/src/deploy/vps/install.sh site`。
6. 删掉解出来的文件：`rm -rf /srv/backups/restore`。

只是某些数据出了问题、机器没坏：不要直接覆盖正在用的库。先用 `ADS_PROJECT=ads-check` 恢复到旁边一个单独的数据库里查（`ADS_PROJECT=ads-check restore-backup.sh <目录>`，只会起数据库和 Release；查完 `ADS_PROJECT=ads-check c down -v`），确认要怎么修再动正式的。

最多丢一天的数据（恢复到最近一次凌晨 3 点）。Railway 那种恢复到一分钟前的功能没有了，见 [backup-runbook.md](backup-runbook.md)。

## 监控

- 外部在线检测：`https://ads.clinkai.app`（检测 `/api/readiness`，期望 200）。
- 每日备份和硬盘的检测由服务器底座发信号。

## Railway

2026-12-03 搬完。Railway 上的项目留 7 天，确认没问题由负责人手动删（不要让 Claude 删）。在那之前 Railway 上是这样（都能改回去，什么都没删）：

| 服务 | 现在 | 改回去 |
|---|---|---|
| `marketai-web` | 启动命令换成一行 Node：所有请求 301 跳到 `https://ads.clinkai.app`，路径和参数不变 | 清空启动命令，重新部署 |
| `marketai-worker`、`marketai-dispatcher` | 当前部署已停止（Railway 的「停止部署」），免得两边同时跑任务、同时调 Meta 的接口 | 重新部署 |
| `marketai-web`、`api`、`worker`、`dispatcher`、`release` | 和 GitHub 断开了：合并到 main 不会再在 Railway 上部署 | `railway service source connect --repo heart-cannot-beat/marketai --branch main --service <服务>` |
| `marketai-api`、`marketai-postgres` | 还在跑，数据停在 2026-12-03 切换那一刻 | — |

`deploy/railway/` 和 [railway-beta-runbook.md](railway-beta-runbook.md) 留作参考，2026-12 起不用。
