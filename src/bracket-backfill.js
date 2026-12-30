// Championship brackets for leagues left out of the rating.
//
// A league's title comes only from its winners bracket (src/career-metrics.js), and until December
// 2026 the importer fetched the bracket only for rated leagues. A league left out of the rating for
// its format (median matchups, best ball) still has a playoff bracket and a champion, so every title
// won there was missing, while its completed season still counted towards the seasons a title was
// possible in (src/legacy/career-v7.js). The importer now fetches the bracket for any NFL league with
// a playoff start (wantsBracket), and backfillBrackets fetches it once for the completed leagues
// imported before that.
import {sleeper} from './sleeper.js';

/** Whether a league's winners bracket is worth fetching: rated, or an NFL league with playoffs. */
export function wantsBracket(league){
 const raw=league?.raw||{};
 return !!league?.eligible||(raw.sport==='nfl'&&Number(raw.settings?.playoff_week_start)>0&&Number(raw.settings?.playoff_teams)>=2);
}

// A numeric setting, or null (CASE, since AND does not guarantee the check runs before the cast).
const NUMBER=key=>`(CASE WHEN jsonb_typeof(l.raw->'settings'->'${key}')='number' THEN (l.raw->'settings'->>'${key}')::numeric END)`;

/**
 * Fetch and store the bracket of up to `limit` completed, imported leagues left out of the rating
 * that have none. Brackets are stored as Sleeper returns them, an empty one included, so each league
 * is asked once; a response that is not a list is left out and asked again on a later day.
 */
export async function backfillBrackets(db,{limit=2500,fetch=sleeper}={}){
 const done={leagues:0,stored:0};
 const todo=(await db.query(`SELECT l.id,l.eligible,jsonb_build_object('sport',l.raw->'sport','settings',l.raw->'settings') raw
   FROM leagues l
   WHERE NOT l.eligible AND l.coverage='excluded' AND l.raw->>'status'='complete'
    AND l.raw->>'sport'='nfl' AND ${NUMBER('playoff_week_start')}>0 AND ${NUMBER('playoff_teams')}>=2
    AND NOT EXISTS(SELECT 1 FROM brackets b WHERE b.league_id=l.id)
   ORDER BY l.season DESC,l.id LIMIT $1`,[limit])).rows.filter(wantsBracket); // the same test in SQL, so leagues without playoffs never fill the limit
 for(const league of todo){
  done.leagues++;
  const bracket=await fetch(`league/${league.id}/winners_bracket`);
  if(!Array.isArray(bracket))continue;
  await db.query('INSERT INTO brackets VALUES($1,$2) ON CONFLICT(league_id) DO NOTHING',[league.id,JSON.stringify(bracket)]);
  done.stored++;
 }
 return done;
}
