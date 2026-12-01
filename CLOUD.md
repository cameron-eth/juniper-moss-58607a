# Running the worker on Fly.io

The worker (crawler, ranking, cloud sync to First Ballot's Supabase, and the lookup dispatcher) runs
on one always-on Fly.io machine instead of a laptop. Nothing about how it works changes: it is the
same `src/server.js` and `scripts/dispatch-rank-requests.js`, with the same `.env.sync` settings.

| Piece | Where |
|---|---|
| Worker database (PGlite: queue, raw imports, API cache) | Fly volume `sleeper_data`, mounted at `/data`, database at `/data/live` |
| Rankings, lookups, sync health | Supabase, `sleeper_rank` schema (unchanged) |
| Settings | Fly secrets, imported from `.env.sync` |
| Machine | `sleeper-rank-worker`, San Jose (`sjc`, next to Supabase us-west-1), shared-cpu-4x, 8 GB |

The machine has no public port. The web process listens on 127.0.0.1 for the dispatcher only.

`scripts/cloud-start.js` starts both processes and restarts either 30 seconds after it exits; Fly
restarts the machine if the supervisor itself dies. It **will not start on an empty volume**, so a
deploy before the database is uploaded just waits (`Not starting: no database in /data/live`).
`SLEEPER_ALLOW_EMPTY=1` overrides that, for a deliberate fresh start only.

## One-time move from the laptop

1. Stop the local worker and its supervisor (`scripts/run-worker.py`). Two workers must never sync
   to Supabase at once.
2. Install flyctl and log in: `fly auth login`.
3. From this folder: `scripts/fly-setup.sh [database-path] [volume-gb]`. The database path defaults
   to `~/.local/share/sleeper-rank/rebuilt`; the volume to 40 GB (it must hold the database and its
   compressed copy during the upload).

The script creates the app and volume, imports `.env.sync` as secrets, deploys, uploads a
compressed copy of the database, checks its size, unpacks it beside `/data/live` and moves it into
place in one step. The worker starts within a minute. Keep the local database until the first
cloud ranking publishes.

## Day to day

- Logs: `fly logs -a sleeper-rank-worker`
- Shell: `fly ssh console -a sleeper-rank-worker`
- Deploy a change: `fly deploy -a sleeper-rank-worker` (the volume and its database are kept)
- Change a setting: `fly secrets set NAME=value -a sleeper-rank-worker` (restarts the worker)
- Health: First Ballot's `/api/data-health` alerts when lookups wait over 3 hours or the last sync
  is stale (`sleeper_rank_pipeline_health()` in Supabase).
- Backups: `fly volumes snapshots list sleeper_data` (Fly snapshots volumes daily).

## Memory

The laptop ran with an 8 GB heap ceiling. The machine has 8 GB and the heap is capped at 6 GB
(`WORKER_HEAP_MB` in `fly.toml`) to leave room for PGlite. Check real use after the first daily
ranking (`fly machine status`); scale down with `fly scale memory` if it stays well under.
