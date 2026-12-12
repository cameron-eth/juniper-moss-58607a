// First publication is recorded once per manager and format, across ranking runs.
export const activitySchema = `
CREATE TABLE IF NOT EXISTS ranking_activity(manager_id text NOT NULL,cohort text NOT NULL,username text NOT NULL,published_at timestamptz,PRIMARY KEY(manager_id,cohort));
CREATE INDEX IF NOT EXISTS ranking_activity_recent ON ranking_activity(published_at DESC) WHERE published_at IS NOT NULL;
INSERT INTO ranking_activity(manager_id,cohort,username)
 SELECT manager_id,cohort,coalesce(payload->>'username',manager_id) FROM ranking_rows WHERE ranked
 ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION record_ranking_activity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.ranked THEN
  INSERT INTO ranking_activity(manager_id,cohort,username,published_at)
  VALUES(NEW.manager_id,NEW.cohort,coalesce(NEW.payload->>'username',NEW.manager_id),clock_timestamp()) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
-- Created only when missing: trigger DDL locks ranking_rows exclusively, which would queue behind
-- (and hold up) the site's reads when it reads the worker's tables live.
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='ranking_activity_published' AND tgrelid='ranking_rows'::regclass) THEN
  CREATE TRIGGER ranking_activity_published AFTER INSERT OR UPDATE OF ranked ON ranking_rows FOR EACH ROW EXECUTE FUNCTION record_ranking_activity();
 END IF;
END $$;
`;
// table: where the published run's activity is recorded (rankingTable in src/ranking-store.js).
export async function readRankingActivity(query,table='ranking_activity') {
 const result=await query(`SELECT manager_id,cohort,username,published_at FROM ${table}
 WHERE published_at>now()-interval '1 hour' ORDER BY published_at DESC LIMIT 30`);
 const rate=await query(`SELECT count(DISTINCT manager_id)::int total FROM ${table} WHERE published_at>now()-interval '1 hour'`);
 return {managers:result.rows,perMinute:rate.rows[0].total/60,windowMinutes:60,asOf:new Date().toISOString()};
}
