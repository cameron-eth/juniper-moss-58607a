// Each complete league-week contributes once, regardless of league size or scoring scale.
const clamp = value => Math.max(0, Math.min(100, value));
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

export function normalizedScoring(scores) {
  const weeks = new Map(), totals = new Map();
  for (const row of scores) {
    const key = `${row.league_id}:${row.week}`;
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key).push(row);
  }
  for (const rows of weeks.values()) {
    if (rows.length < 2) continue;
    const ownerCounts=new Map();
    for(const row of rows)if(row.manager_id)ownerCounts.set(row.manager_id,(ownerCounts.get(row.manager_id)||0)+1);
    const points = rows.map(row => Number(row.points));
    const average = mean(points);
    const deviation = Math.sqrt(mean(points.map(value => (value - average) ** 2)));
    for (const row of rows) {
      if (!row.manager_id || ownerCounts.get(row.manager_id)!==1) continue;
      const current = totals.get(row.manager_id) || {sum: 0, weeks: 0};
      // A zero-variance week is neutral. Cap outliers so one anomalous week cannot dominate.
      const standardized=deviation > 0 ? clamp(50 + 20 * (row.points - average) / deviation) : 50;
      const allPlay=100*rows.reduce((sum,peer)=>sum+(peer.roster_id===row.roster_id?0:row.points>peer.points?1:row.points===peer.points?.5:0),0)/(rows.length-1);
      current.sum += (standardized+allPlay)/2;
      current.weeks++;
      totals.set(row.manager_id, current);
    }
  }
  return new Map([...totals].map(([id, total]) => [id, {value: total.sum / total.weeks, weeks: total.weeks}]));
}

export function scheduleAdjustedRecords(games, scores) {
  const weeks = new Map(), results = new Map();
  for (const row of scores) {
    const key = `${row.league_id}:${row.week}`;
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key).push(row);
  }
  for (const game of games) {
    if (game.phase !== 'regular') continue;
    const rows = weeks.get(`${game.league_id}:${game.week}`);
    if (!rows || rows.length < 2) continue;
    const owners=rows.map(row=>row.manager_id);
    for (const [id, own, opponent] of [[game.a, game.points_a, game.points_b], [game.b, game.points_b, game.points_a]]) {
      if(owners.filter(owner=>owner===id).length!==1)continue;
      const opponentPercentile = 100 * rows.reduce((sum, row) => sum + (opponent > row.points ? 1 : opponent === row.points ? .5 : 0), 0) / rows.length;
      const current = results.get(id) || {adjustedSum: 0, games: 0};
      // Neutral opponent = 50. A hard schedule offsets part of an observed loss;
      // no pre-week opponent Elo is added separately.
      current.adjustedSum += clamp(100 * (own > opponent ? 1 : own === opponent ? .5 : 0) + .5 * (opponentPercentile - 50));
      current.games++;
      results.set(id, current);
    }
  }
  return new Map([...results].map(([id, total]) => [id, {value: total.adjustedSum / total.games, games: total.games}]));
}

export function lineupEfficiency(scores) {
  const totals = new Map();
  const ownerCounts=new Map();
  for(const row of scores)if(row.manager_id){const key=`${row.league_id}:${row.week}:${row.manager_id}`;ownerCounts.set(key,(ownerCounts.get(key)||0)+1);}
  for (const row of scores) {
    if(ownerCounts.get(`${row.league_id}:${row.week}:${row.manager_id}`)!==1)continue;
    if (!row.manager_id || !Number.isFinite(row.max_points) || !Number.isFinite(row.points) || row.max_points < row.points - .05 || row.max_points <= 0) continue;
    const current = totals.get(row.manager_id) || {actual: 0, maximum: 0, weeks: 0};
    current.actual += row.points;
    current.maximum += row.max_points;
    current.weeks++;
    totals.set(row.manager_id, current);
  }
  return new Map([...totals].map(([id, total]) => [id, {value: clamp(100 * total.actual / total.maximum), weeks: total.weeks, ...total}]));
}
