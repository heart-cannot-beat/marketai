# deploy/vps：在自己的服务器上跑 MarketAI

日常运维（部署、日志、重启、回滚、从备份恢复）见 [docs/operations/vps-runbook.md](../../docs/operations/vps-runbook.md)。这里是文件清单和一次性的搬家步骤。

## 文件

| 文件 | 做什么 |
|---|---|
| `compose.yml` | web、api、worker、postgres、release、dispatcher。不映射端口；只有 web 接 `edge`（别名 `ads-web`）；桶凭据只给 api、worker、release |
| `compose.sh` | `docker compose` 加上项目名和 `build.env`。所有脚本都走它 |
| `check_env.py` | 按 `deploy/railway/env/*.env.contract` 查每个服务的 env 文件：REQUIRED 有值、DENIED 不在、`META_WRITE_ACCESS_TOKEN` 为空、权限 600。只打印变量名 |
| `deploy.sh` | 拉代码 → 查 env → 等别的打包 → 逐个打包 → Release → 重启 |
| `set-r2.sh` | 用户在自己的终端运行，填 R2 令牌（不显示），写 `r2.env` 并试着列一次桶 |
| `backup-hook.sh` | 每日备份钩子，`install.sh hook` 装到 `/srv/ads/backup.sh` |
| `restore-backup.sh` | 从每日备份的 `.dump` 恢复两个库 |
| `dispatch.sh`、`systemd/` | 派发授权：`clinkai-ads-dispatch.timer` 每 5 分钟起一次，没跑完不重叠 |
| `ads.caddy` | 站点文件模板，`install.sh site` 填上域名放进 `/srv/edge/sites/` |
| `install.sh` | `hook`、`timer`、`site`、`status` |
| `migrate/` | 从 Railway 搬过来用的一次性脚本，见下 |

## 从 Railway 搬过来（2026-12，一次性）

前提：服务器底座装好了（`/srv/edge` 的 Caddy、`edge` 网络、每日备份定时器），代码在 `/srv/ads/src`。

| 步 | 在哪 | 做什么 |
|---|---|---|
| 1 | 用户自己的终端 | `ssh -t deploy@<服务器> bash /srv/ads/src/deploy/vps/set-r2.sh`：填 `clinkai-ads-files` 桶的令牌 |
| 2 | 有 Railway CLI 的电脑 | `VPS_SSH=deploy@<服务器> RAILWAY_PROJECT=<项目名> ADS_DOMAIN=ads.clinkai.app deploy/vps/migrate/from-railway.sh env`：把 Railway 五个服务的变量直接写进服务器的 env 文件（`migrate/import_railway_env.py`：地址改成新的，密钥原样，不显示任何值） |
| 3 | 服务器 | `deploy.sh --build-only`：先打包 |
| 4 | 服务器 | `migrate/copy-bucket.sh`：先把 Railway 桶里的文件拷到 R2（可以重复跑，第二次只拷新增的） |
| 5 | 有 Railway CLI 的电脑 | `from-railway.sh dump`：在 Railway 的数据库服务里 `pg_dump` 两个库（纯 SQL 再 gzip），经 SSH 传到服务器 `/srv/ads/migration/<库>.sql.gz`，到了核对 SHA-256 和结尾那行「dump complete」 |
| 6 | 服务器 | `migrate/restore.sh /srv/ads/migration`：建角色、每个库在一个事务里导入（保留 owner 和权限，出错整库回滚）、跑 Release、每张表数行数并算内容哈希、再用 `deploy/release/restore-rehearsal.sh` 在服务器上备份恢复一遍 |
| 7 | 有 Railway CLI 的电脑 | `from-railway.sh counts`：两边每张表的行数和内容哈希对一遍（`migrate/table_fingerprints.sql`，16 和 18 上结果一样） |

为什么是纯 SQL：Railway 上是 PostgreSQL 18，服务器上是 16（和 CI 一样），16 的 `pg_restore` 读不了 18 的归档；纯 SQL 里只有开头一行 `SET transaction_timeout` 是 17 以后才有的，`restore.sh` 去掉它。

5–7 先演练一遍（不停机，Railway 照常跑；演练时**不起** worker 和派发定时器，免得重复执行任务）。正式那次要停机：

1. Railway（2026-12-03 实际这样做的，`railway api` 和 `railway service source disconnect`）：先停掉 Worker、派发授权和 Web 的当前部署（`deploymentStop`，写入立刻停了）；Web 的启动命令换成一行 Node，把所有请求 301 到新地址，重新部署；五个服务和 GitHub 断开，合并到 main 不再部署到 Railway。当天 Railway 的订阅也取消了，改不回去了，见 [vps-runbook.md → Railway](../../docs/operations/vps-runbook.md#railway)。
2. 再跑一次 2、4（只拷新增）、5、6（`restore.sh ... --replace`）、7。
3. `deploy.sh --no-pull`，`install.sh hook`，`install.sh timer`。
4. 用户在 Cloudflare 加 A 记录 `ads` → 服务器 IP（灰云）。解析生效后 `install.sh site`，Caddy 自己签证书。
5. 核对：`validate-live.sh`、登录、MFA、上传、邀请、Worker 处理一个任务、派发定时器、cookie 没有 Domain、第二天的备份里有两个库。
6. 删掉 `/srv/ads/migration/`（里面有 Railway 桶的令牌和两份库）。
