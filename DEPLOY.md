# Deploy Guide

Production runs on the `gym-vps` server (since 2026-12-23), the demo on Vercel. Commands run from `app/`.

## Where it runs

| Site | Where | Data |
|---|---|---|
| https://skmills.goxx.app | `gym-vps`: systemd `skmills` (127.0.0.1:3020) behind nginx | libSQL container `skmills-db` (127.0.0.1:18080), files in `/var/lib/skmills-db` |
| https://sk-mills.vercel.app | Vercel `sk-mills` (account darkenedz1) | none, forwards to the address above (`next.config.ts` redirects) |
| https://erp-weaving.vercel.app | Vercel `erp-weaving` (account darkenedz1) | `demo/demo.db`, made-up sample data (`DEMO_DB=1`, no DB keys) |

## Ship a change

```bash
git push skmills main && git push origin main && git push demo main
bash D:/Softwares/Weaving/deploy-vps.sh
```

- The push updates the demo. **The mill's site only changes when `deploy-vps.sh` runs**: it sends HEAD, runs the tests and the build in a new folder, switches over, and goes back by itself if the site does not answer.
- Vercel Hobby only builds commits **authored by the account owner**, so this repo's local git identity must stay `darkenedZ1` (GitHub noreply address).
- `npm run build` runs the regression tests first; a failing test stops the deploy.

## Backups

Every night at 02:00 Karachi `skmills-backup.timer` saves one consistent, checked copy to `/var/backups/skmills` (last 30 kept) and to Google Drive `SK-Mills-Backups` (all kept). Run one now: `ssh gym-vps systemctl start skmills-backup`. A copy is a plain gzipped SQLite file.

## Environment variables

Production reads `/etc/skmills/app.env` on the server.

| Name | production | erp-weaving |
|---|---|---|
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | set | **never set** |
| `SESSION_SECRET` | own value | own value — must differ from sk-mills (tokens carry the role) |
| `NEXT_PUBLIC_APP_URL` | site URL | site URL |
| `DEMO_DB` | — | `1` |

`app/.env.turso` still points at the OLD Turso database (closed for changes, stale). Do not use it for live data.

## Schema changes

1. Edit `src/db/schema.ts`.
2. Write a `migrate-*.mjs` script (`CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ADD COLUMN`, idempotent).
3. Run it locally, then once against production on the server, with `/etc/skmills/app.env` loaded.
4. Rebuild the demo database (`./node_modules/.bin/tsx demo/build-demo-db.ts`) or the demo breaks; re-scan it for client names and phone numbers.

Take a backup first (Settings → Backup, or `/api/backup`) before anything destructive on production.

## Rollback

- Code: `ssh gym-vps`, swap `/var/www/skmills` with `/var/www/skmills-previous`, then `systemctl restart skmills`.
- Data: unzip a backup into a NEW local file, inspect, then decide. There is no automatic rollback.
