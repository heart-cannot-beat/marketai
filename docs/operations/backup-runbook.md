# Backup Runbook

> **2026-12 起**生产跑在自己的服务器上（[vps-runbook.md](vps-runbook.md)），不在 Railway 上了。
> Railway 的 PITR（恢复到一分钟前）随之没有了：现在是**每天一次**备份，**最多丢一天的数据**，
> 备份在 Cloudflare R2，留 30 天。下面「Railway PITR」一节只留作历史参考。

## Backup Strategy

| Mechanism | RPO | Scope | Where | Retention |
|-----------|-----|-------|-------|-----------|
| Daily logical dump | 1 day | Both databases + the env files that decrypt them | R2 bucket `clinkai-backups`, age-encrypted | 30 days |
| Pre-release logical dump | Per-release | Both databases | R2 uploads bucket, `committed/platform-release-backups/` | Not rotated |
| ~~Railway PITR~~ | ~~~1 minute~~ | — | Railway | No longer available (2026-12) |

## Daily Backup (self-hosted, 2026-12 onward)

Every day at 03:00 Asia/Tokyo the server's backup timer (`clinkai-backup.timer`,
owned by the server's base layer) calls the product hook `/srv/ads/backup.sh`
(installed from [`deploy/vps/backup-hook.sh`](../../deploy/vps/backup-hook.sh)).
The hook runs `deploy/release/backup.sh` with the PostgreSQL 16 client against
both databases and writes `marketai_{control,domain}_<time>_<sha>.dump`
(`pg_dump --format=custom --no-owner --no-privileges`) plus `.meta.json` files.
The base layer then packs them with `/srv/ads/*.env`, encrypts the package with
an age public key (the private key is held offline by the owner), uploads it to
R2 and deletes R2 copies older than 30 days. Success and failure are reported
to an external cron monitor; a missed or failed run alerts.

- Run one now: `sudo systemctl start clinkai-backup.service`, then read
  `journalctl -u clinkai-backup`.
- Restore: [vps-runbook.md → 从备份恢复](vps-runbook.md#从备份恢复)
  (`deploy/vps/restore-backup.sh`).
- Monthly drill: the owner runs the base layer's `drill.sh` (needs the age
  private key); it restores the latest dumps into a throwaway database and
  counts rows.

What changed from Railway: recovery point is the last 03:00 backup (up to one
day of data lost), not one minute before the incident.

## Railway PITR (Point-in-Time Recovery) — historical, not available since 2026-12

Railway PostgreSQL plugins include continuous WAL archiving. PITR was always
enabled and provided the finest-grained recovery while production ran on
Railway.

### Restore via PITR (Railway only)

PITR restores to a new Railway PostgreSQL plugin (sibling), not in-place.

1. Open Railway dashboard → PostgreSQL plugin → Backups
2. Select a point in time (within 15 minutes of the target)
3. Railway provisions a new plugin with the restored data
4. Verify using `deploy/release/restore-rehearsal.sh` against the sibling
5. If valid, update service connection strings to point at the restored plugin
6. Decommission the old plugin after confirming health

## Pre-Release Backup

Every production release automatically takes a logical dump before any
migration runs. This is enforced by `deploy/release/release.sh` — setting
`RELEASE_SKIP_BACKUP=true` is rejected in production.

### Backup artifacts

Each backup produces two files per database in `$BACKUP_DIR`:

```
marketai_control_20260922T143000Z_abc1234.dump
marketai_control_20260922T143000Z_abc1234.meta.json
marketai_domain_20260922T143000Z_abc1234.dump
marketai_domain_20260922T143000Z_abc1234.meta.json
```

The `.meta.json` file records:
- Database identity (name, connected user)
- Timestamp and git SHA
- Migration version at backup time
- Dump file size

### Manual pre-release backup

```bash
CONTROL_OWNER_DATABASE_URL="..." \
DOMAIN_OWNER_DATABASE_URL="..." \
BACKUP_LABEL="manual" \
  bash deploy/release/backup.sh
```

## Scheduled Backups

On the self-hosted server this is the daily backup above. Elsewhere, configure a
cron job or external scheduler to run:

```bash
CONTROL_OWNER_DATABASE_URL="..." \
DOMAIN_OWNER_DATABASE_URL="..." \
BACKUP_LABEL="daily" \
  bash deploy/release/backup.sh
```

### Recommended schedule

| Schedule | Label | Retention |
|----------|-------|-----------|
| Daily at 03:00 UTC | `daily` | 30 days |
| Weekly Sunday 03:00 UTC | `weekly` | 30 days |

### Retention

`BACKUP_RETENTION_DAYS` (default 30) controls automatic cleanup of old `.dump`
and `.meta.json` files. Set to `0` to disable cleanup (manage externally).

## Restore from Logical Dump

```bash
# 1. Create a fresh database (or use an existing empty one)
createdb -U postgres marketai_domain_restored

# 2. Restore
pg_restore --dbname=marketai_domain_restored \
  --no-owner --no-privileges \
  marketai_domain_20260922T143000Z_abc1234.dump

# 3. Verify
psql -d marketai_domain_restored -c "SELECT version_num FROM alembic_version"

# 4. If restoring to production: re-converge roles
SUPERUSER_DATABASE_URL="..." \
  bash deploy/postgres/apply-domain-roles.sh
```

## Backup Verification

Run the restore rehearsal monthly to prove backup integrity:

```bash
CONTROL_OWNER_DATABASE_URL="..." \
DOMAIN_OWNER_DATABASE_URL="..." \
SUPERUSER_DATABASE_URL="..." \
  bash deploy/release/restore-rehearsal.sh
```

The rehearsal verifies:
- Database identity and schema version
- Row count equality for every table
- Money column totals (cost_ledger, ad_daily_metrics)
- Critical table content hashes

## Customer Data Deletion

Online customer data is removed within 30 days of an approved deletion request.
Backup retention is 30 days, which means:

- Backups taken before a deletion request may contain the deleted data
- After 30 days, those backups are automatically removed by retention cleanup
- A restore from a backup older than the deletion request may reintroduce
  deleted data — verify against the deletion log before serving traffic

## Audit Evidence Retention

Audit evidence is retained for one year. This is longer than backup retention.
Audit tables should use append-only patterns and are not subject to the same
deletion timeline as customer data.
