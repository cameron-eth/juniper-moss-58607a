# Sleeper Rank

A runnable local MVP for discovering the Sleeper manager network and ranking managers with a transparent, multi-metric algorithm. The primary ranking is a deterministic weighted score of raw performance and competition metrics, not a regression model.

## Current scoring and refresh status (v8 candidate)

Published rankings stay on career-v7 by default. `SLEEPER_SKILL_V8=1` opts a worker into the experimental career-v8 model only after historical MaxPF data has been backfilled and the held-out report reviewed. Do not enable it just to change the displayed score: the configured source database had 216,912 discovered leagues but zero imported games and weekly scores on 2026-10-26, so a predictive claim is not supported. The older 43.0% backtest is historical v5 evidence, not a validation of v8.

V8 uses fixed weights: Redraft/Keeper winning 25%, normalized scoring 35%, schedule-adjusted performance 15%, MaxPF lineup efficiency 20%, championships 5%; Dynasty 25%, 30%, 15%, 25%, 5%. Normalized all-play combines each complete week’s all-play percentile with a capped points z-score against that league-week distribution. Schedule adjustment uses the opponent's percentile in that same week and gives no separate opponent-Elo bonus. MaxPF uses an exact legal lineup assignment from player-level matchup points and league slots. Missing or inconsistent lineup data withholds that metric and can withhold a rank; it never receives a favorable default.

Current-season eligible leagues with observed results are queued once daily by the persistent worker for a fresh roster, bracket and most recent two completed matchup weeks; a serverless web deployment alone cannot run this schedule. Refreshed weeks replace their score and game rows in one transaction. Cached historical matchups can backfill MaxPF when player metadata is available. Every ranking snapshot records its actual algorithm version. Run `node --test` for scoring, import, refresh and snapshot checks. Run `DATABASE_INITIALIZED=1 node --env-file=.env.aiven src/run-backtest.js` against a read-only source to write `public/backtest-v8.json`; the report compares v8 against frozen v7, prior win rate, prior all-play and chance on identical future-season matchups. Do not use a second process against the live PGlite directory.

The sections below document earlier versions and collection architecture; the v8 candidate definition and rollout status above take precedence where versions differ.

## Run

Node 20+ required.

```sh
npm install
npm run demo
DATA_DIR=data/demo npm start
```

Open http://localhost:3000. The demo contains 24 fictional managers, 18 league seasons, and 1,512 synthetic matchups. Demo and live data are deliberately kept separate. Stop the server before changing databases or accessing the embedded database from another process.

For live discovery:

```sh
DATA_DIR=data/live npm start
```

Search for a Sleeper username on the homepage. If it is missing, choose Find on Sleeper; known profiles without results offer Find my results. Crawl settings are internal and are not exposed in the public UI. Participants discovered from bounded leagues may exceed the queued-user limit; that limit controls expansion, not observed membership storage. Completed jobs mean the bounded frontier finished, not that an account's full history is known.

Local mode uses PGlite, an embedded PostgreSQL engine with persistent disk storage. For a PostgreSQL service:

```sh
docker compose up -d
export DATABASE_URL=postgres://sleeper:local-development-only@localhost:5432/sleeper_rank
npm start
```

Environment values are read from the process; `.env.example` is a reference and is not automatically loaded. `HOST` defaults to loopback. This MVP has no user authentication and is intended for local use.

For a separate worker, use PostgreSQL, set `EXTERNAL_WORKER=1` on the web process, and run `npm run worker` with the same `DATABASE_URL`. Use the Recalculate action after an external worker completes; embedded worker mode calculates automatically when idle. The limiter is shared through the database, defaults to 60 requests/minute, and accepts `SLEEPER_REQUESTS_PER_MINUTE=1..120`. Keep workers on the same database for a shared budget.

## Ranking algorithm v1

| Metric | Weight | Raw input and normalization |
|---|---:|---|
| Winning | 35% | 100 × (wins + 0.5 × ties) / games |
| Quality-win rate | 20% | 100 × quality wins / all games |
| Schedule strength | 15% | 100 / (1 + 10^((1500 − average pre-week opponent Elo) / 400)) |
| Scoring performance | 20% | Average league-week all-play percentage, ties worth half |
| Consistency | 10% | Mean season win percentage − population standard deviation, floored at zero |

All metrics are bounded to 0–100, multiplied by their weights, then summed. Weights are explicit product assumptions, not optimized or validated parameters. Winning and consistency intentionally overlap. Quality-win rate uses all games as its denominator, so stronger schedules provide more quality-win opportunities; that is an intentional emphasis on difficulty, not an independent statistical estimate. A single observed season's consistency equals its win percentage.

Career wins/losses/ties, quality-win totals, game counts, league counts, distinct series, and seasons remain visible. Volume does not directly contribute points. More data affects eligibility and evidence confidence.

Opponent Elo is supporting context, not the primary rank. Neutral prior 1500; K=24; same-week outcomes use frozen pre-week ratings. Each edge's update weight is 1 / max(games played by either manager in that week), preserving zero-sum updates while limiting concurrent volume. No seasonal regression or decay is applied. Quality wins require an opponent's pre-week Elo ≥1550 and ≥20 prior games. Context ratings have not been calibrated against representative real data.

Eligibility: ≥20 observed games, ≥2 distinct league series, membership in the largest connected component of the exact-format cohort. Other managers retain provisional scores without global ranks. Isolated groups cannot claim globally established status. Connections can still be sparse; this is a basic safeguard, not proof of comparable absolute skill.

Confidence is an evidence index: 100 × (1 − exp(−games/40)) × min(1, series/3). It is not a probability, standard error, or credible interval. Percentiles compare established managers within a cohort only. Equal rounded scores share ranks.

League quality averages participant composite scores; it never feeds back into rankings. Initial fixed grade thresholds: S≥75, A≥65, B≥55, C≥45, D≥35, F otherwise. These thresholds need empirical tuning. Elo spread reports parity separately. Historical league pages currently use participants' career scores, not scores frozen at that league season's end.

## Data and ingestion

- Canonical user and league IDs; league renewals linked by previous league IDs.
- Persistent breadth-first frontier with depth, provenance, leases, status, attempts, and error messages.
- PostgreSQL `SKIP LOCKED` task claims, per-job budget locks, bounded retries, backoff and request spacing.
- Week-level checkpointing and atomic replacement make ingestion resumable and idempotent.
- Refresh option reloads completed matchup weeks for commissioner corrections.
- Current NFL week excluded. Completed historical regular-season weeks only.
- Custom scores override computed scores; ties preserved; byes not treated as wins.
- Co-owned and unowned rosters excluded from individual game attribution.
- Raw format rules and roster data retained. Exact scoring, roster slots, league size, and type define cohorts. Best ball, median matchups, missing format metadata, and non-NFL/regular formats are excluded.
- Playoff brackets retained, but postseason records and placements are not yet derived.

The [Sleeper API documentation](https://docs.sleeper.com/) describes user-to-league and league-to-user discovery and recommends staying below 1,000 calls/minute. This implementation defaults to 60 requests/minute shared across workers, caches discovery responses for 24 hours, and honors upstream cooldowns. The API is read-only and has no global user directory. Its documentation distinguishes free non-commercial use from commercial licensing.

## Components

- `src/ingest.js`: discovery and resumable ingestion.
- `src/db.js`: PostgreSQL schema and database adapters.
- `src/sleeper.js`: API client, eligibility, completed-week and matchup normalization.
- `src/rating.js`: raw metrics, opponent context, composite ranking and league quality.
- `src/service.js`: separate computation and versioned snapshots.
- `src/server.js`: application API and local web server.
- `public/`: responsive dashboard, search/filter/sort, manager breakdowns, league profiles, discovery activity, methodology.

## Validation

```sh
npm test
# Run evaluation while the embedded server is stopped:
DATA_DIR=data/demo npm run evaluate
```

Tests cover composite weights, ties, same-week update ordering, volume neutrality for duplicated concurrent games, provisional groups, pre-week leakage, points normalization, no seasonal regression, commissioner overrides, current-week exclusion, format separation, persistent discovery budgets, deduplication, and checkpoint reuse.

Evaluation uses chronological walk-forward predictions in the latest season. It reports composite rank ordering accuracy and Elo/win-rate probability calibration, Brier score, and log loss. The composite is not a probability, so Brier scores are not applied to the raw composite score. Demo evaluation verifies execution only; synthetic data is not evidence of model superiority.

## Remaining phases and production limits

This implements the core discovery → regular-season ingestion → composite ranking → profile loop. It does not yet implement postseason outcomes, championship/playoff percentages, historical final placements, season/rolling ranking selectors, strongest-win detail, season-over-season improvement, league comparison, graph visualization, or calibrated cross-format global rankings.

The rating batch loads the observed population in memory and snapshots JSON; the frontend returns all matching managers. Before large-scale operation, add keyset pagination, normalized rating/snapshot tables, incremental computation, job-level historical coverage summaries, transactional lease fencing, a full migration framework, ingestion deduplication across concurrent jobs, and authentication for a hosted deployment. Default mode is one worker. Tasks renew their leases every 30 seconds and completion writes check the attempt number; side-effect transactions still need full lease fencing before robust multi-worker deployment. PostgreSQL service deployment and multiple workers have not been integration-tested here.

Historical owners are inferred from current season roster snapshots; mid-season ownership changes cannot be reconstructed reliably. Missing evidence is not counted as a loss. The application ranks the observed eligible population, not every Sleeper user.


## Large-network discovery

A separate discovery-only mode now supports a **target of up to 2,000,000 queued managers and 2,000,000 league seasons**, with up to 100 graph hops. This is a configured upper bound, not a guarantee of reachable population or a million-user load-test result. The current full-history ranking batch is still an MVP; do not confuse discovery scale with rating-computation scale.

```sh
# While the embedded live server is stopped; creates a persisted job:
DATA_DIR=data/live npm run crawl -- camfleety 2025
# Runs or resumes queued work, with conservative request pacing:
DATA_DIR=data/live SLEEPER_REQUESTS_PER_MINUTE=60 npm start
```

The CLI queues work; the web process executes it. Embedded mode permits one process per database. For an existing running server, use the internal job API instead of opening the embedded database from another process. Avoid creating overlapping jobs unnecessarily. Jobs resume after restarting with the same database.

Discovery-only mode fetches user league lists and league participants, stores canonical users and league-user edges, and skips rosters, matchups, brackets, and automatic ranking computation. One season is used initially to minimize requests. Additional seasons can be crawled later if the frontier becomes exhausted.

Upstream controls:

- One request at a time in the default worker; at most 60 requests/minute by default.
- Database-shared request reservations and global cooldown after 429/5xx responses.
- `Retry-After` seconds and HTTP-date parsing; exponential delay for transient errors.
- Persistent 24-hour response cache, five-minute NFL-state cache, and in-process identical-request coalescing. Cache is shared across jobs.
- Bounded, deduplicated persistent frontier. O(1)-sized job counters replace repeated full-frontier counts when enforcing budgets.
- Participant upserts and relationship inserts are batched per league. Sleeper has no documented bulk discovery endpoint, so HTTP calls themselves cannot be combined into one bulk request.
- Pause stops new claims; an already-running task finishes. Resume restarts queued work. Completed jobs retain their records.

The network directory uses indexed `(lower(username), id)` keyset pagination, capped at 100 records per request. The default UI shows 50 at a time. Task inspection is capped at 100 records, with `after=<task id>` available in the API. Overview counts are cached for 30 seconds.

At 60 requests/minute, one million uncached requests alone take at least 11.6 days, before network time, backoffs, and additional league calls. Manager yield depends on overlap among leagues; no fixed completion date is promised. The local crawl runs only while the server and computer remain running. Persistent state makes restarts resumable; it does not provide cloud uptime.

Production PostgreSQL remains the intended storage for millions of users. The current live bootstrap uses embedded PostgreSQL because the local Docker daemon was unavailable. No cloud deployment or million-user benchmark has been performed.


## Public interface and profile requests

The public app is a light, benchmark-style leaderboard with score bars, a win-percentage/schedule scatter plot, a highlighted score column, and stacked metric contributions. All charts use observed ratings; missing data shows an empty state. The user-facing flow contains no crawl configuration or queue controls.

Search reads the local directory only (debounced by 300 ms). An explicit Find on Sleeper / Find my results action posts to `/api/lookup`, which resolves the name and queues a bounded history request for the current and previous season, at depth zero with one user and up to 40 leagues. Repeated names reuse a persisted request for 24 hours; concurrent identical requests coalesce. Lookup work takes priority over broad discovery, shares the same request budget and response cache, and leaves the existing expansion job intact.

The client checks lookup progress every 15 seconds. Rankings refresh after history tasks, at most once per 30 seconds; discovered users without games are excluded from the ranking batch inputs. Profile requests can still return no eligible history or partial data. Complete/partial requests are reused during the cooldown rather than repeatedly hitting Sleeper.


## Redraft and Dynasty career leaderboards (current behavior)

The public leaderboard now has two views: **Redraft · Career** and **Dynasty · Career**. A manager has one row in each applicable view, aggregating observed league-seasons across scoring-rule variants. Keeper leagues are not merged into either view. Historical requests scan supported seasons from 2017 through the current year (up to 1,000 league-seasons per profile), with the same shared conservative limiter and cache. The new career request scope does not reuse old two-season requests.

Career W–L–T uses each league-season's roster standings once, falling back to observed matchup results when standings are unavailable. It is a regular-season record, not postseason totals. This record can include formats excluded from the eligible matchup model. The profile separately reports the number of matchups contributing to the score, discovered leagues, leagues with records, seasons, and backfill status. No observed record is certified as complete all-time history.

Opponent context now combines eligible games within Redraft or Dynasty, with within-league all-play scoring normalization. Career scores retain winning 35%, quality wins 20%, scoring 20%, and consistency 10%; competition is split into 7.5% average opponent strength and 7.5% league-field strength. League strength uses the mean context Elo of the other observed participants, transformed to 0–100 and averaged across observed rated league-seasons. It is not fed back into Elo. These overlapping competition signals intentionally share the original 15% allocation.

Career ranks are numeric positions within Redraft or Dynasty even when provisional, with evidence/coverage displayed separately. The cross-format combined score is an experimental ranking index, not a claim of calibrated cross-format skill. Historical results and league strength change while backfills progress.

## Capacity and API usage measurement

`GET /api/capacity` reports two separate collection stages for a target of one million unique managers:

1. Mapping: user-season league lists and league participants, deduplicated by canonical manager ID.
2. Career performance: remaining user-season enumeration and per-league-season participant, roster, weekly matchup, and bracket fetches. League downloads are shared among managers rather than multiplied by every manager.

Persistent minute-bucket telemetry now counts upstream attempts by endpoint category and outcome, with cache hits tracked separately. Its start timestamp is included. Earlier API cache contents reconstruct only distinct successful endpoints; they cannot recover retries, failures, null results, or repeated refreshes and are not represented as exact historical request counts. No extra Sleeper requests are made to produce this report.

The mapping extrapolation uses the observed previous-season call-to-new-manager ratio. The performance estimate uses the mean league-season memberships among users whose 2017–current-year league lists were all fetched. Small, nonrandom samples are explicitly identified. Assumptions include 14 completed weeks where applicable, one roster and bracket fetch, and a conservative participant fetch per league-season. Supported-season searches include empty responses because those still cost requests.

Base performance projections assume an optimistic average of 12 target managers sharing each league-season. Actual roster size is not proof of target-user overlap. The report includes 6-way and 3-way sharing sensitivity, plus scenarios for 3, 10, 30, and 60 lifetime league-seasons per manager. Mapping sensitivity at 2× and 4× calls/user is scenario analysis, not a confidence interval.

At the unchanged 60 calls/minute limit, ideal throughput is 86,400 calls/day. Planning throughput assumes 80% utilization: 69,120 calls/day, with 24/7 uptime. Both stages share this budget; their sequential-equivalent times add. These collection estimates exclude ranking compute, future refreshes, retries, state refreshes, and postseason matchup ingestion. The current local process stops when the computer/server stops. Production-scale ranking remains unbenchmarked.

The broad mapping job remains active. Performance ingestion currently prioritizes requested career profiles; bulk performance ingestion for every discovered manager has not yet been enabled. Capacity estimates describe that future bulk workload, not a claim that one million histories are already being collected.

## Production and local discovery

Production: https://sleeper-rank.vercel.app (Vercel team `firstballot`).
The hosted app reads Aiven Free PostgreSQL through a small client connection pool with CA verification.
`DATABASE_URL` and `DATABASE_INITIALIZED=1` are production environment variables.
Schema initialization is performed separately using `database()` without the initialized flag.
Database credentials stay server-side. The public API uses the same database, indexed queries, and shared rate-limit table.

The worker runs on GitHub Actions with its data in Supabase: see [CLOUD.md](CLOUD.md). To run it locally instead:

```sh
DATA_DIR=data/live node --env-file=.env.sync src/server.js
```

The gitignored `.env.sync` contains `SYNC_DATABASE_URL`, `CLOUD_SERVING_ONLY=1`, and the shared Sleeper rate budget (950 total, 200 discovery, 750 enrichment requests/minute). Do not set local
`DATABASE_URL`: the crawler's durable queue and API cache remain in local PGlite.
The publisher performs a resumable first copy, then sends acknowledged batches of
up to 500 changes. It checks again 60 seconds after each cycle completes. Failures
leave unacknowledged records queued. Newly discovered parent records are synced
before their memberships. The computer and worker must remain running for fresh
cloud data and queued profile imports; the hosted site remains readable while offline.

Leaderboards use indexed cursor pagination (50 rows by default, 100 maximum).
Profile league history loads 25 memberships at a time. Website profile requests
are deduplicated for 24 hours, queue-limited, and consumed by the local worker under
the existing Sleeper request budget. Cloud administration routes are disabled.
Discovery totals are mapped users, not fully evaluated careers. Ranking computation
still runs locally over the imported dataset; million-user computation has not been
load-tested. Historical snapshots currently require periodic retention management.

## Public read API

Documentation: https://sleeper-rank.vercel.app/api.html
Base: `/api/v1` (no API key; GET/HEAD only, public CORS).
Endpoints: `/overview`, `/rankings`, `/managers?q=prefix`, `/managers/:id`.
All `/api` traffic shares a 60-request/60-second per-IP quota held atomically in
PostgreSQL's `public_api_limits` table, including legacy website routes so they cannot
bypass the quota. Quota failure returns 503; exceeded quotas return 429 plus
Retry-After. Responses are private/no-store. The immediate Vercel proxy is trusted
for client address resolution; do not expose this process behind arbitrary proxies
without reviewing that setting. Expired counters are opportunistically removed.
`/api/v1` never schedules imports or makes Sleeper requests. Local scraping uses
its own existing Sleeper budget and is unaffected by public HTTP quotas.

Exact username lookup: `GET /api/v1/rankings/by-username/camfleety`.
Returns `ranks.redraft` and `ranks.dynasty`, with status `ranked`, `unranked`,
or `not_available`. Usernames are case-insensitive and accept a leading @.
The API documentation page is linked in main navigation and includes a live reader.

League strength ranks: `GET /api/v1/leagues/{league_id}/rank`. Ranks compare
imported league-seasons within the same pod and season, with ties sharing a rank.
Provisional evidence remains explicitly flagged. These strength indices are not
career Sleeper scores. Snapshots are materialized in `league_ranking_rows` and
synced before the ranking snapshot pointer, so reads use a composite primary key.
API-specific indexes live in `src/api-indexes.js`; production additions use
CREATE INDEX CONCURRENTLY to avoid blocking writes. Verified query plans use
indexes for exact username, username-prefix, established-ranking pages and league
rank lookups. Measured on the current dataset, not a million-user load test.
Methodology is available at `/methodology.html`.

## Algorithm v5 (experimental)

Performance now uses fixed weights only: Redraft/Keeper winning 30%, complete-week
all-play 50%, pre-week opponent strength 20%; Dynasty 40/40/20. There is no missing
metric reweighting. Titles/playoffs have a separate achievement index; margins,
PF/PA, quality wins, consistency and league strength remain descriptive. Confidence
is separate and accounts for known coverage and independent calendar season-weeks.
A rank requires the existing qualification rule plus 13 rated games, 13 complete
scoring weeks and 80% known eligible record/matchup/scoring coverage. NR cap stays 30.
League strength uses pre-week participant ratings and cannot incorporate later
seasons. Publishing league ranks requires five covered leagues in a pod/season.

Frozen v4 implementations are retained in `src/legacy/`. Versioned parameters and
backtest output are public at `/algorithm-v5.json` and `/backtest-v5.json`. Run
`src/run-backtest.js` against a read-only data source (DATABASE_INITIALIZED=1);
never open the live PGlite directory from another process. The current 129 paired
held-out games do not establish predictive superiority; the score anchors remain
unchanged and are not calibrated probabilities. Recompute and publish a new snapshot
after algorithm changes; old snapshots remain available for audit.

Canonical documentation paths are `/methodology` and `/api`; Vercel clean URLs
redirect the old .html links.

Cloud storage keeps manager and league metadata, memberships, and the latest ranking snapshot. Raw imports and API cache remain local. A verified local archive is stored in `backups/`; it is excluded from deployments. Seed a new empty database with `node --env-file=.env.aiven scripts/seed-serving-db.js`, then let the resumable sync populate the directory. Requests persist in the cloud while the local computer sleeps; enrichment resumes when the worker runs again.

The cloud database is shared (First Ballot's Supabase, `sleeper_rank` schema), so the sync keeps its IO small. Overview totals use planner row estimates; `pending_leagues` is recounted only after the sync changes a league. Dependency rows (managers, leagues) are inserted when missing and never re-upserted. `ranking_rows` and `league_ranking_rows` can be LIST-partitioned by `run_id`: each run loads into its own partition and the previous run's partition is dropped after the pointer moves, instead of `DELETE`, which leaves dead tuples behind. Convert once, after the worker runs this code: `node --env-file=.env.sync scripts/partition-cloud-snapshots.js` (dry run), then add `--apply`. It copies only the published run (writers wait, readers don't), then swaps the tables under a brief exclusive lock.
