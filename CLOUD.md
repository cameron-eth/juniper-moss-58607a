# Running the worker in the cloud (GitHub Actions + Supabase)

The worker (crawler, ranking, cloud sync, lookup dispatcher) runs on GitHub Actions, and keeps its
data in First Ballot's Supabase. No computer of ours has to be on.

| Piece | Where |
|---|---|
| Worker database: raw history, crawl queue, sync state | Supabase schema `sleeper_worker`, role `sleeper_worker` (`sql/worker-schema.sql`) |
| Serving copy: directory, rankings, lookups | Supabase schema `sleeper_rank`, role `sleeper_rank` (unchanged) |
| Compute | `.github/workflows/worker.yml`: runs of about 5h45m; each run that worked 30+ minutes queues the next, with an hourly trigger as backstop |
| Secrets | Actions secrets `WORKER_DATABASE_URL` and `SYNC_DATABASE_URL` (session pooler; runners have no IPv6) |

The `sleeper_worker` role can only use its own schema: not `public` (First Ballot) and not
`sleeper_rank`. It writes the serving copy only through the cloud sync, as the laptop did.

`scripts/cloud-start.js` starts the web process (`src/server.js`, `SLEEPER_SPLIT_BUDGET=1`: discovery,
enrichment and the 09:00 UTC ranking publish) and the dispatcher, restarts either if it exits, and
stops both cleanly at the run's time limit. **It does nothing until the copy below is complete**, so
scheduled runs before then end with a warning instead of crawling from an empty schema.

## One-time move from the Mac

Run on the Mac, in the active code folder (`~/.local/share/sleeper-rank/app`). Nothing here prints a
password or connection string.

1. **No worker running:** `pgrep -fl "src/server.js|run-worker|dispatch-rank"` prints nothing.
2. **Code in GitHub:** `git status` and `git fetch && git diff origin/main --stat` show nothing
   unpushed. The cloud runs what is in GitHub, so commit and push any local changes to `main` first.
3. **This branch:** `git fetch origin claude/cloud-worker && git checkout claude/cloud-worker && npm ci`.
4. **A copy to read from** (APFS clone, instant, no extra space; never read the live directory):
   `python3 scripts/hydrate-local-db.py ~/.local/share/sleeper-rank/rebuilt` (only if files were
   offloaded to iCloud), then
   `cp -cR ~/.local/share/sleeper-rank/rebuilt ~/.local/share/sleeper-rank/rebuilt-export`.
5. **Sizes:** `node scripts/export-to-cloud.js --source ~/.local/share/sleeper-rank/rebuilt-export --exact --current-ranking-only`
   reads only. It prints each table's size on disk, its exact row count and live data size, and the
   ranking runs present. PGlite never vacuums, so rows the worker deleted (every superseded ranking
   run, replaced league data) still take disk space: the live size is what a copy holds. `api_cache`
   is not copied; with `--current-ranking-only`, only the published ranking run is.
6. **Capacity:** compare that total with the Supabase disk (Dashboard → Project Settings → Compute and
   Disk). The database is about 1.3 GB plus WAL today. Grow the disk first if the copy would pass
   about 80% of it; disk autoscaling grows only once every 6 hours, and a full disk makes the whole
   database read-only. Pick `--max-db-gb` below that 80%.
7. **Worker password and GitHub secrets** (needs `gh auth login`):
   `node scripts/worker-credentials.js --admin-env ~/.local/share/sleeper-rank/supabase.env --sync-env .env.sync --github <owner>/<repo>`
   It sets a fresh password (sent as a SCRAM hash), checks the login, writes `worker.env` (mode 600)
   beside `supabase.env`, and stores both connection strings as Actions secrets.
8. **Copy:** `set -a; . ~/.local/share/sleeper-rank/worker.env; set +a; node scripts/export-to-cloud.js --source ~/.local/share/sleeper-rank/rebuilt-export --apply --current-ranking-only --max-db-gb <N>`
   It copies parents first, checks every table's row count, and resumes where it stopped if
   interrupted or if it reaches the ceiling (grow the disk, run it again).
9. **Settings:** `cut -d= -f1 .env.sync` lists the laptop's setting names; any besides
   `SYNC_DATABASE_URL` and those in `worker.yml`'s `env` should be added there.
10. **Start:** Actions → worker → Run workflow (or `gh workflow run worker.yml --repo <owner>/<repo>`).
    Within minutes the queued lookups dispatch, and First Ballot's data-health check clears.
11. Keep `rebuilt`, the clone and `backups/` until the first ranking publishes from the cloud; then
    remove the laptop's launch agent for `scripts/run-worker.py` so it never runs again.

## Day to day

- **Runs and logs:** the repository's Actions tab, workflow `worker`.
- **Health:** First Ballot's `/api/data-health` alerts when lookups wait over 3 hours or the last
  sync is stale (`sleeper_rank_pipeline_health()`).
- **Change a setting:** edit `env` in `worker.yml` (takes effect next run).
- **Stop it:** Actions → worker → Disable workflow, then cancel the running run and any queued one
  (a cancelled run does not queue another; a queued run would re-enable the schedule).
- **Start it:** Actions → worker → Run workflow (after enabling it).
- **Size:** `select pg_size_pretty(pg_database_size(current_database()))` in Supabase.

## The daily ranking's memory

The ranking runs in its own thread (`src/ranking-worker.js`) with its own heap limit
(`RANKING_HEAP_MB`). It reads the history itself, a page at a time and only the columns it uses, and
publishes from there, so the web process never holds the history. Each run logs its memory:
`Ranking read / rated / career / published: … ranking heap N MB, process RSS N MB (peak N MB)`, then
`Ranking published: run … peak process memory N MB`. If the thread reaches its limit, that run fails
with `Ranking computation: Ranking thread reached its heap limit` and is retried five minutes later;
the worker process keeps running (crawler, sync, lookups). `WORKER_HEAP_MB` is no longer set: it
becomes `--max-old-space-size`, which V8 applies to every thread, the ranking thread included.

## Live rankings

With `CLOUD_RANKINGS_LIVE=1` (`worker.yml`) the site reads the ranking where the worker publishes
it, in `sleeper_worker`, instead of a copy the sync loads into `sleeper_rank`. A run is on the site
as soon as the ranking thread commits it, and the database no longer holds every run twice.

- **Pointer.** The sync writes `sleeper_rank.app_state` key `rankings_live` (`{"schema":"sleeper_worker"}`).
  The site (`rankingMeta` in `src/ranking-store.js`) then reads the run from `sleeper_worker.app_state`
  and its rows from `sleeper_worker.ranking_rows`, `league_ranking_rows` and `ranking_activity`. If
  it can't (no access, schema missing), it serves the copy in `sleeper_rank` as before.
- **Access.** On start the worker grants the site's role (`CLOUD_RANKINGS_READER`, default
  `sleeper_rank`) `USAGE` on its schema and `SELECT` on those four tables, with row policies
  `live_rankings_read`: all rows of the two ranking tables, and only the `rankings` row of
  `app_state`. Nothing else in `sleeper_worker` is readable by the site.
- **Publishing without blocking reads.** The worker's two ranking tables are partitioned by run
  (converted once on the first start in live mode, keeping the current run). A run is built as its
  own table, attached, loaded, and the pointer moved in one transaction; the replaced run is removed
  by the sync with `DETACH PARTITION ... CONCURRENTLY`, which waits for reads still using it instead
  of locking new ones out. The worker's startup schema check changes the ranking tables only where
  something is missing, for the same reason.
- **Lookups.** A finished lookup's profile is placed in the worker's published run, so it shows up on
  the site at once.
- **Going back.** Set `CLOUD_RANKINGS_LIVE: '0'` and restart the worker: the sync deletes
  `rankings_live`, the site serves the last copied run, and the sync resumes loading copies. The
  copied run in `sleeper_rank` is left in place while live mode is on, so this works at any time.

## Known limits

- Each query now crosses the network to Supabase instead of a local disk, so crawling may run
  slower than on the laptop. The daily caps (3,000 imports, 3,000 discovery, 1,000 refreshes) are
  unchanged; watch whether they are reached.
- The daily ranking reads the history from Supabase; that counts toward Supabase egress.
- Runs are back to back but not continuous: a few minutes between runs, and a run in progress at
  09:00 UTC publishes the ranking.
