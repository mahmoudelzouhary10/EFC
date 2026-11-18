import { Clan, Match } from "./types";

export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** a single round robin of 10 clans = 9 matchdays. Home & away = two such legs (1-9, 10-18). */
export const LEG_LEN = 9;
export const legOf = (matchday: number) => Math.ceil(matchday / LEG_LEN);
export const legKey = (matchday: number, a: string, b: string) => `${legOf(matchday)}#${pairKey(a, b)}`;

/** 1 = single round (9 matchdays), 2 = home & away (18 matchdays) */
export function repeatsPerPair(matches: Match[]): number {
  const days = new Set(matches.map((m) => m.matchday)).size;
  return days > LEG_LEN ? 2 : 1;
}

/** how many times each pair meets inside each leg (key = "leg#pair") */
export function pairCounts(matches: Match[]): Map<string, number> {
  const map = new Map<string, number>();
  matches.forEach((m) => {
    const k = legKey(m.matchday, m.home_clan_id, m.away_clan_id);
    map.set(k, (map.get(k) ?? 0) + 1);
  });
  return map;
}

export type RoundReport = {
  /** clans that appear more than once in the round */
  dupClans: string[];
  /** active clans that have no match in the round */
  idle: string[];
  /** unplayed matches whose pairing already happens in the same leg */
  dupPairMatchIds: string[];
  /** unplayed matches that still include a withdrawn clan */
  withdrawnMatchIds: string[];
  /** number of separate problems, 0 = round is fine */
  problems: number;
};

export function analyzeRound(
  roundMatches: Match[],
  clans: Clan[],
  counts: Map<string, number>,
  _repeats?: number
): RoundReport {
  void _repeats;
  const active = clans.filter((c) => !c.withdrawn);
  const withdrawn = new Set(clans.filter((c) => c.withdrawn).map((c) => c.id));

  const seen = new Map<string, number>();
  roundMatches.forEach((m) => {
    seen.set(m.home_clan_id, (seen.get(m.home_clan_id) ?? 0) + 1);
    seen.set(m.away_clan_id, (seen.get(m.away_clan_id) ?? 0) + 1);
  });

  const dupClans = Array.from(seen.entries()).filter(([, n]) => n > 1).map(([id]) => id);
  const idle = active.filter((c) => !seen.has(c.id)).map((c) => c.id);
  const dupPairMatchIds = roundMatches
    .filter((m) => !m.played && (counts.get(legKey(m.matchday, m.home_clan_id, m.away_clan_id)) ?? 0) > 1)
    .map((m) => m.id);
  const withdrawnMatchIds = roundMatches
    .filter((m) => !m.played && (withdrawn.has(m.home_clan_id) || withdrawn.has(m.away_clan_id)))
    .map((m) => m.id);

  return {
    dupClans,
    idle,
    dupPairMatchIds,
    withdrawnMatchIds,
    problems: dupClans.length + (idle.length > 0 ? 1 : 0) + dupPairMatchIds.length + withdrawnMatchIds.length,
  };
}

export type Duplicate = {
  a: string;
  b: string;
  leg: number;
  rounds: number[];
  matchIds: string[];
  /** at least one of the copies is unplayed, so it can be moved */
  fixable: boolean;
};

/** Pairs of active clans that meet more than once inside the same leg. */
export function findDuplicates(matches: Match[], clans: Clan[]): Duplicate[] {
  const activeIds = new Set(clans.filter((c) => !c.withdrawn).map((c) => c.id));
  const groups = new Map<string, Match[]>();
  const D = LEG_LEN * repeatsPerPair(matches);
  matches.forEach((m) => {
    if (m.matchday < 1 || m.matchday > D) return;
    if (!activeIds.has(m.home_clan_id) || !activeIds.has(m.away_clan_id)) return;
    const k = legKey(m.matchday, m.home_clan_id, m.away_clan_id);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(m);
  });
  const out: Duplicate[] = [];
  groups.forEach((ms) => {
    if (ms.length < 2) return;
    out.push({
      a: ms[0].home_clan_id,
      b: ms[0].away_clan_id,
      leg: legOf(ms[0].matchday),
      rounds: ms.map((m) => m.matchday).sort((x, y) => x - y),
      matchIds: ms.map((m) => m.id),
      fixable: ms.some((m) => !m.played),
    });
  });
  return out.sort((x, y) => x.rounds[0] - y.rounds[0]);
}

/** Rounds that are not a clean set of 5 matches, or contain a repeated pairing. */
export function violationRounds(matches: Match[], clans: Clan[]): Set<number> {
  const out = new Set<number>();
  const withdrawn = new Set(clans.filter((c) => c.withdrawn).map((c) => c.id));
  const D = LEG_LEN * repeatsPerPair(matches);
  for (let d = 1; d <= D; d++) {
    const rm = matches.filter((m) => m.matchday === d);
    if (rm.length !== 5) out.add(d);
    const seen = new Set<string>();
    rm.forEach((m) => {
      [m.home_clan_id, m.away_clan_id].forEach((id) => {
        if (seen.has(id)) out.add(d);
        seen.add(id);
      });
      if (!m.played && (withdrawn.has(m.home_clan_id) || withdrawn.has(m.away_clan_id))) out.add(d);
    });
  }
  // matches stranded outside the league's rounds
  matches.forEach((m) => { if (!m.played && (m.matchday < 1 || m.matchday > D)) out.add(Math.min(Math.max(m.matchday, 1), D)); });
  findDuplicates(matches, clans).forEach((dup) => {
    matches.filter((m) => dup.matchIds.includes(m.id) && !m.played).forEach((m) => out.add(m.matchday));
  });
  return out;
}

/**
 * Pairs up the clans that have no match in a round, avoiding any pairing
 * that already happened in the same leg. Returns null when impossible.
 */
export function autoComplete(
  idle: string[],
  counts: Map<string, number>,
  _repeats?: number,
  matchday = 1
): [string, string][] | null {
  void _repeats;
  if (idle.length === 0 || idle.length % 2 !== 0) return null;
  let budget = 20000;

  const solve = (left: string[]): [string, string][] | null => {
    if (left.length === 0) return [];
    if (budget-- <= 0) return null;
    const [first, ...rest] = left;
    const order = [...rest].sort(() => Math.random() - 0.5);
    for (const partner of order) {
      if ((counts.get(legKey(matchday, first, partner)) ?? 0) >= 1) continue;
      const remaining = rest.filter((x) => x !== partner);
      const tail = solve(remaining);
      if (tail) return [[first, partner], ...tail];
    }
    return null;
  };

  return solve([...idle].sort(() => Math.random() - 0.5));
}
