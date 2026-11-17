import { Clan, Match } from "./types";
import { pairKey, repeatsPerPair } from "./fixtureCheck";

export type PlannedMatch = {
  matchday: number;
  home: string;
  away: string;
  /** set when this is an existing unplayed match that simply stays */
  existingId?: string;
};

export type RebuildPlan =
  | {
      ok: true;
      /** every unplayed match of the new plan, by matchday */
      rounds: Record<number, PlannedMatch[]>;
      /** existing unplayed matches to delete */
      remove: string[];
      /** brand new matches to insert */
      add: { matchday: number; home_clan_id: string; away_clan_id: string }[];
      keptCount: number;
      /** clans that sit out a round (their replaced clan already took that slot) */
      idle: Record<number, string[]>;
      /** pairs of original clans that could not be fitted: [a, b, missing meetings] */
      unmet: [string, string, number][];
      /** true when every required meeting was placed */
      complete: boolean;
    }
  | { ok: false; reason: string };

/**
 * Rebuilds every UNPLAYED match of a running league from scratch.
 *
 * Fixed: all played matches never move.
 * Rules the new schedule obeys:
 *   1. In every round each active clan plays at most once, and rounds are
 *      filled back up to 5 matches.
 *   2. No two clans meet more often than the league allows (1 in a single
 *      round, 2 in home & away).
 *   3. Two ORIGINAL clans (not marked as replacements) must meet exactly as
 *      many times as the league allows in total, counting what they already
 *      played. Replacement clans just fill the slots of the clans they replaced.
 * Existing unplayed matches that already fit are kept as they are, so only
 * the broken parts change.
 */
export function rebuildPlan(clans: Clan[], matches: Match[], replacementIds: Set<string>): RebuildPlan {
  const active = clans.filter((c) => !c.withdrawn);
  if (active.length !== 10) {
    return { ok: false, reason: `لازم يكون في الدرجة 10 كلانات نشطة بالظبط (دلوقتي ${active.length}).` };
  }
  const perDay = 5;
  const activeIds = active.map((c) => c.id);
  const activeSet = new Set(activeIds);
  const M = repeatsPerPair(matches);
  const D = 9 * M;

  const played = matches.filter((m) => m.played);
  const unplayed = matches.filter((m) => !m.played);

  const playedPair = new Map<string, number>();
  played.forEach((m) => {
    const k = pairKey(m.home_clan_id, m.away_clan_id);
    playedPair.set(k, (playedPair.get(k) ?? 0) + 1);
  });

  // ---- the rounds that still have room ----
  type Round = { d: number; free: string[]; freeSet: Set<string>; slots: number; skips: number };
  const rounds: Round[] = [];
  for (let d = 1; d <= D; d++) {
    const pm = played.filter((m) => m.matchday === d);
    const occupied = new Set<string>();
    pm.forEach((m) => { occupied.add(m.home_clan_id); occupied.add(m.away_clan_id); });
    const free = activeIds.filter((id) => !occupied.has(id));
    let slots = perDay - pm.length;
    if (slots > Math.floor(free.length / 2)) slots = Math.floor(free.length / 2);
    if (slots <= 0) continue;
    rounds.push({ d, free, freeSet: new Set(free), slots, skips: free.length - 2 * slots });
  }
  if (rounds.length === 0) return { ok: false, reason: "مفيش جولات فاضلة ليها ماتشات متبقية." };

  // existing unplayed matches that are still usable, per round
  const existing: Record<number, Map<string, Match>> = {};
  unplayed.forEach((m) => {
    if (!activeSet.has(m.home_clan_id) || !activeSet.has(m.away_clan_id)) return;
    const mp = (existing[m.matchday] ||= new Map());
    const k = pairKey(m.home_clan_id, m.away_clan_id);
    if (!mp.has(k)) mp.set(k, m);
  });

  // ---- obligations between ORIGINAL clans ----
  const orig = activeIds.filter((id) => !replacementIds.has(id));
  const capInit = new Map<string, number>();
  const mustInit = new Map<string, number>();
  for (let i = 0; i < activeIds.length; i++) {
    for (let j = i + 1; j < activeIds.length; j++) {
      const k = pairKey(activeIds[i], activeIds[j]);
      const cap = Math.max(0, M - (playedPair.get(k) ?? 0));
      capInit.set(k, cap);
      if (!replacementIds.has(activeIds[i]) && !replacementIds.has(activeIds[j])) mustInit.set(k, cap);
    }
  }
  void orig;

  const shuffle = <T,>(a: T[]) => {
    const r = [...a];
    for (let i = r.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [r[i], r[j]] = [r[j], r[i]];
    }
    return r;
  };

  type Result = { chosen: Record<number, [string, string][]>; idle: Record<number, string[]>; unmet: [string, string, number][] };

  const attempt = (strict: boolean, preferExisting: boolean, order: number[], budget: number): Result | null => {
    const capLeft = new Map(capInit);
    const mustLeft = new Map(mustInit);
    const chosen: Record<number, [string, string][]> = {};
    const idle: Record<number, string[]> = {};
    const idleCount: Record<string, number> = {};
    let nodes = 0;

    const mustDeg = (id: string) => {
      let t = 0;
      mustLeft.forEach((v, k) => { if (v > 0 && k.split("|").includes(id)) t += v; });
      return t;
    };

    const forwardOk = (pos: number) => {
      if (!strict) return true;
      const degAvail: Record<string, number> = {};
      for (let j = pos + 1; j < order.length; j++) {
        rounds[order[j]].free.forEach((id) => (degAvail[id] = (degAvail[id] ?? 0) + 1));
      }
      let ok = true;
      const deg: Record<string, number> = {};
      mustLeft.forEach((left, k) => {
        if (!ok || left <= 0) return;
        const [a, b] = k.split("|");
        deg[a] = (deg[a] ?? 0) + left;
        deg[b] = (deg[b] ?? 0) + left;
        let avail = 0;
        for (let j = pos + 1; j < order.length; j++) {
          const r = rounds[order[j]];
          if (r.freeSet.has(a) && r.freeSet.has(b)) avail++;
        }
        if (avail < left) ok = false;
      });
      if (!ok) return false;
      for (const id of Object.keys(deg)) if (deg[id] > (degAvail[id] ?? 0)) return false;
      return true;
    };

    const allMustDone = () => {
      let done = true;
      mustLeft.forEach((v) => { if (v > 0) done = false; });
      return done;
    };

    const solveRound = (pos: number): boolean => {
      if (pos === order.length) return strict ? allMustDone() : true;
      const r = rounds[order[pos]];
      const nodeList = shuffle(r.free).sort((a, b) => {
        const ra = replacementIds.has(a) ? 1 : 0;
        const rb = replacementIds.has(b) ? 1 : 0;
        if (ra !== rb) return ra - rb;
        return mustDeg(b) - mustDeg(a);
      });
      const used = new Set<string>();
      const acc: [string, string][] = [];
      const skipped: string[] = [];

      const rec = (i: number): boolean => {
        if (nodes++ > budget) return false;
        while (i < nodeList.length && used.has(nodeList[i])) i++;
        if (i === nodeList.length) {
          if (acc.length !== r.slots) return false;
          // apply
          acc.forEach(([a, b]) => {
            const k = pairKey(a, b);
            capLeft.set(k, (capLeft.get(k) ?? 0) - 1);
            if ((mustLeft.get(k) ?? 0) > 0) mustLeft.set(k, (mustLeft.get(k) ?? 0) - 1);
          });
          skipped.forEach((id) => (idleCount[id] = (idleCount[id] ?? 0) + 1));
          chosen[r.d] = acc.map((p) => [...p] as [string, string]);
          idle[r.d] = [...skipped];
          if (forwardOk(pos) && solveRound(pos + 1)) return true;
          // undo
          acc.forEach(([a, b]) => {
            const k = pairKey(a, b);
            capLeft.set(k, (capLeft.get(k) ?? 0) + 1);
            if (mustInit.has(k) && (mustLeft.get(k) ?? 0) < (mustInit.get(k) ?? 0)) mustLeft.set(k, (mustLeft.get(k) ?? 0) + 1);
          });
          skipped.forEach((id) => (idleCount[id] -= 1));
          delete chosen[r.d];
          delete idle[r.d];
          return false;
        }
        const a = nodeList[i];
        used.add(a);
        const partners: { b: string; s: number }[] = [];
        for (let j = i + 1; j < nodeList.length; j++) {
          const b = nodeList[j];
          if (used.has(b)) continue;
          const k = pairKey(a, b);
          if ((capLeft.get(k) ?? 0) <= 0) continue;
          let s = Math.random() * 10;
          if (preferExisting && existing[r.d]?.has(k)) s += 1000;
          if ((mustLeft.get(k) ?? 0) > 0) s += 300;
          partners.push({ b, s });
        }
        partners.sort((x, y) => y.s - x.s);
        const canSkip = skipped.length < r.skips;
        const skipFirst = canSkip && replacementIds.has(a);

        if (skipFirst) {
          skipped.push(a);
          if (rec(i + 1)) return true;
          skipped.pop();
        }
        for (const { b } of partners) {
          used.add(b);
          acc.push([a, b]);
          if (rec(i + 1)) return true;
          acc.pop();
          used.delete(b);
        }
        if (canSkip && !skipFirst) {
          skipped.push(a);
          if (rec(i + 1)) return true;
          skipped.pop();
        }
        used.delete(a);
        return false;
      };

      return rec(0);
    };

    if (!solveRound(0)) return null;
    const unmet: [string, string, number][] = [];
    mustLeft.forEach((v, k) => { if (v > 0) { const [a, b] = k.split("|"); unmet.push([a, b, v]); } });
    return { chosen, idle, unmet };
  };

  const chrono = rounds.map((_, i) => i);
  let result: Result | null = null;
  let strictFound = false;

  for (let a = 0; a < 40 && !result; a++) {
    const order = a < 6 ? chrono : shuffle(chrono);
    result = attempt(true, a % 2 === 0, order, 60000);
    if (result) strictFound = true;
  }
  if (!result) {
    // relaxed: fill every round, keep as many required meetings as possible
    let best: Result | null = null;
    for (let a = 0; a < 25; a++) {
      const r = attempt(false, a % 2 === 0, a < 3 ? chrono : shuffle(chrono), 60000);
      if (r && (!best || r.unmet.length < best.unmet.length)) best = r;
      if (best && best.unmet.length === 0) break;
    }
    result = best;
  }
  if (!result) {
    return { ok: false, reason: "ماقدرتش أبني جدول للجولات الفاضلة. اتأكد إن الكلانات النشطة 10 وإن علامات الكلانات الجديدة صح." };
  }

  // ---- diff against what exists ----
  const home: Record<string, number> = {};
  played.forEach((m) => (home[m.home_clan_id] = (home[m.home_clan_id] ?? 0) + 1));
  const keptIds = new Set<string>();
  const roundsOut: Record<number, PlannedMatch[]> = {};
  const add: { matchday: number; home_clan_id: string; away_clan_id: string }[] = [];

  // first pass: keep matches that already exist in the same round
  const pending: { d: number; a: string; b: string }[] = [];
  for (const d of Object.keys(result.chosen).map(Number).sort((x, y) => x - y)) {
    roundsOut[d] = [];
    for (const [a, b] of result.chosen[d]) {
      const ex = existing[d]?.get(pairKey(a, b));
      if (ex && !keptIds.has(ex.id)) {
        keptIds.add(ex.id);
        home[ex.home_clan_id] = (home[ex.home_clan_id] ?? 0) + 1;
        roundsOut[d].push({ matchday: d, home: ex.home_clan_id, away: ex.away_clan_id, existingId: ex.id });
      } else {
        pending.push({ d, a, b });
      }
    }
  }
  // second pass: orient new matches so home games stay balanced
  pending.forEach(({ d, a, b }) => {
    const aHome = (home[a] ?? 0) <= (home[b] ?? 0);
    const [h, w] = aHome ? [a, b] : [b, a];
    home[h] = (home[h] ?? 0) + 1;
    add.push({ matchday: d, home_clan_id: h, away_clan_id: w });
    roundsOut[d].push({ matchday: d, home: h, away: w });
  });

  const remove = unplayed.filter((m) => !keptIds.has(m.id)).map((m) => m.id);

  return {
    ok: true,
    rounds: roundsOut,
    remove,
    add,
    keptCount: keptIds.size,
    idle: result.idle,
    unmet: result.unmet,
    complete: strictFound && result.unmet.length === 0,
  };
}
