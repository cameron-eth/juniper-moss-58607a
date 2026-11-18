export const apiIndexes=[
 "CREATE INDEX IF NOT EXISTS rankings_username_prefix ON ranking_rows(run_id,cohort,lower(payload->>'username') text_pattern_ops)",
 'CREATE INDEX IF NOT EXISTS managers_username_latest ON managers(lower(username),updated_at DESC,id)',
 'CREATE INDEX IF NOT EXISTS rankings_established_page ON ranking_rows(run_id,cohort,ranked DESC,coalesce(score,-1) DESC,manager_id COLLATE "C" DESC) WHERE NOT provisional',
 'CREATE INDEX IF NOT EXISTS memberships_profile_leagues ON memberships(manager_id,league_id,roster_id)'
];
export const leagueRankingSchema=`CREATE TABLE IF NOT EXISTS league_ranking_rows(run_id TEXT NOT NULL,league_id TEXT NOT NULL,payload JSONB NOT NULL,PRIMARY KEY(run_id,league_id));`;
