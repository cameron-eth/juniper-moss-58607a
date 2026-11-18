const inactive = new Set(['BN', 'IR', 'TAXI', 'RESERVE']);
const flex = {
  FLEX: ['RB', 'WR', 'TE'], SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
  WRRB_FLEX: ['WR', 'RB'], REC_FLEX: ['WR', 'TE'], IDP_FLEX: ['DL', 'LB', 'DB', 'DE', 'DT', 'CB', 'S'],
  DL: ['DL', 'DE', 'DT'], DB: ['DB', 'CB', 'S'],
};

function eligible(slot, player) {
  const positions = Array.isArray(player?.fantasy_positions) ? player.fantasy_positions : [player?.position];
  const allowed = flex[slot] || [slot];
  return positions.some(position => allowed.includes(position));
}

// Exact weighted assignment across starting slots; greedy filling can miss the best lineup.
export function maximumLineupPoints(entry, slots, players) {
  const active = slots.filter(slot => !inactive.has(slot));
  const points = entry?.players_points;
  if (!active.length || active.length > 16 || !points || !Array.isArray(entry?.starters)) return null;
  const candidates = Object.entries(points).filter(([id, value]) => Number.isFinite(value) && players[id] && active.some(slot => eligible(slot, players[id])));
  if (candidates.length < active.length) return null;
  const complete = (1 << active.length) - 1;
  let states = new Map([[0, 0]]);
  for (const [id, value] of candidates) {
    const next = new Map(states);
    for (const [mask, score] of states) for (let i = 0; i < active.length; i++) {
      if ((mask & (1 << i)) || !eligible(active[i], players[id])) continue;
      const target = mask | (1 << i);
      next.set(target, Math.max(next.get(target) ?? -Infinity, score + value));
    }
    states = next;
  }
  const maximum = states.get(complete);
  const actual = entry.custom_points ?? entry.points;
  // A custom score or unknown starting slot makes the comparison unreliable.
  const starterTotal = Array.isArray(entry.starters_points) && entry.starters_points.length === active.length
    ? entry.starters_points.reduce((sum, value) => sum + value, 0) : null;
  if (!Number.isFinite(maximum) || !Number.isFinite(actual) || !Number.isFinite(starterTotal) ||
      Math.abs(starterTotal - actual) > .05 || maximum < actual - .05) return null;
  return Math.round(maximum * 100) / 100;
}
