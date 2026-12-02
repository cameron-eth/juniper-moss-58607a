// Keeps the shared Supabase database inside the cloud sync's storage budget (CLOUD_SYNC_MAX_MB).
// Past that budget the sync pauses (src/cloud-sync.js), so First Ballot would stop receiving
// rankings and lookups while imports kept growing the database (Devin, #16). Two parts:
//
// - pruneApiCache: Sleeper responses expire after a day (src/sleeper.js) but were never deleted;
//   on the laptop they had reached 2.9 GB. Entries more than CACHE_RETENTION_DAYS past expiry go,
//   in small batches. players/nfl stays (the ranking run's MaxPF backfill reads it). The ranking
//   run's recovery from cached matchups only covers weeks missing scores, which the importer now
//   writes in the same transaction as the week's games.
// - storageGuard: imports and discovery pause while the database is above 90% of the budget;
//   lookups, refreshes and the sync carry on. Only with a hosted database (DATABASE_URL) and an
//   explicit CLOUD_SYNC_MAX_MB, so a laptop's own PGlite is never limited by it.
export const CACHE_RETENTION_DAYS = 7;
export const PAUSE_SHARE = 0.9;
const MB = 1024 * 1024;

export const PRUNE_SQL = `DELETE FROM api_cache WHERE path IN (
  SELECT path FROM api_cache WHERE expires_at < now() - interval '${CACHE_RETENTION_DAYS} days' AND path <> 'players/nfl' LIMIT $1)`;

/** Deletes one batch of long-expired cache entries; returns how many. */
export async function pruneApiCache(db, limit = 5000) {
  const result = await db.query(PRUNE_SQL, [limit]);
  return result.rowCount ?? result.affectedRows ?? 0;
}

/** The sync's budget in bytes when the guard applies, else null. */
export function budgetBytes(env = process.env) {
  if (!env.DATABASE_URL || !env.CLOUD_SYNC_MAX_MB) return null;
  const mb = Number(env.CLOUD_SYNC_MAX_MB);
  return Number.isFinite(mb) && mb > 0 ? mb * MB : null;
}

export const importsPaused = (bytes, budget) => budget != null && bytes > PAUSE_SHARE * budget;

/** A size check shared by the lanes, re-measured at most every `everyMs`. */
export function storageGuard(db, {env = process.env, everyMs = 10 * 60 * 1000, now = () => Date.now()} = {}) {
  const budget = budgetBytes(env);
  let checkedAt = -Infinity, bytes = 0, logged = -Infinity;
  return {
    async paused() {
      if (budget == null) return false;
      if (now() - checkedAt >= everyMs) {
        bytes = Number((await db.query('SELECT pg_database_size(current_database()) AS bytes')).rows[0].bytes);
        checkedAt = now();
      }
      const paused = importsPaused(bytes, budget);
      if (paused && now() - logged >= 60 * 60 * 1000) {
        logged = now();
        console.log(`Imports and discovery paused: database ${Math.round(bytes / MB)} MB, over ${Math.round(PAUSE_SHARE * 100)}% of the ${Math.round(budget / MB)} MB sync budget (CLOUD_SYNC_MAX_MB)`);
      }
      return paused;
    },
  };
}
