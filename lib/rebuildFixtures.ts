import { Clan, Match } from "./types";
import { LEG_LEN, legOf, pairKey, repeatsPerPair, violationRounds } from "./fixtureCheck";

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
      /** every re-planned match of the open rounds, by matchday */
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
      /** rounds whose matches actually change */
      changedRounds: number[];
    }
  | { ok: false; reason: string };

export type RebuildOptions = {
  /** only these rounds may change; every other unplayed match is locked in place */
  openRounds?: Set<number>;
  attempts?: number;
  budget?: number;
  /** allow an incomplete plan when no complete one exists */
  relaxed?: boolean;
  /** extra successful tries to compare, keeping the one that changes least */
  extra?: number;
};

/**
 * Rebuilds the UNPLAYED matches of a running league (all of them, or only the
 * rounds in `openRounds`). Played matches never move.
 *
 * A home & away league is two legs of 9 rounds. The rules the plan obeys:
 *   1. every round is filled back up to 5 matches, nobody plays twice in a round;
 *   2. inside one leg a pair meets at most once;
 *   3. two ORIGINAL clans (not marked as replacements) meet exactly once per leg,
 *      counting what was already played;
 *   4. matches that already fit are kept where they are.
 */
export function rebuildPlan(
  clans: Clan[],
  matches: Match[],
  replacementIds: Set<string>,
  opts: RebuildOptions = {}
): RebuildPlan {
  const active = clans.filter((c) => !c.withdrawn);
  if (active.length !== 10) {
    return { ok: false, reason: `لازم يكون في الدرجة 10 كلانات نشطة بالظبط (دلوقتي ${active.length}).` };
  }
  const perDay = 5;
  const activeIds = active.map((c) => c.id);
  const activeSet = new Set(activeIds);
  const legs = repeatsPerPair(matches);
  const D = LEG_LEN * legs;
  const open = opts.openRounds;

  const played = matches.filter((m) => m.played);
  const unplayedAll = matches.filter((m) => !m.played);
  // unplayed matches outside the open rounds stay exactly as they are
  const locked = open ? unplayedAll.filter((m) => m.matchday >= 1 && m.matchday <= D && !open.has(m.matchday)) : [];
  const lockedIds = new Set(locked.map((m) => m.id));
  const fixed = [...played, ...locked];
  const changeable = unplayedAll.filter((m) => !lockedIds.has(m.id));

  const lk = (leg: number, a: string, b: string) => `${leg}#${pairKey(a, b)}`;
  const fixedPair = new Map<string, number>();
  fixed.forEach((m) => {
    const k = lk(legOf(m.matchday), m.home_clan_id, m.away_clan_id);
    fixedPair.set(k, (fixedPair.get(k) ?? 0) + 1);
  });

  // ---- the rounds that still have room ----
  type Round = { d: number; leg: number; free: string[]; freeSet: Set<string>; slots: number; skips: number };
  const rounds: Round[] = [];
  for (let d = 1; d <= D; d++) {
    if (open && !open.has(d)) continue;
    const fm = fixed.filter((m) => m.matchday === d);
    const occupied = new Set<string>();
    fm.forEach((m) => { occupied.add(m.home_clan_id); occupied.add(m.away_clan_id); });
    const free = activeIds.filter((id) => !occupied.has(id));
    let slots = perDay - fm.length;
    if (slots > Math.floor(free.length / 2)) slots = Math.floor(free.length / 2);
    if (slots <= 0) continue;
    rounds.push({ d, leg: legOf(d), free, freeSet: new Set(free), slots, skips: free.length - 2 * slots });
  }
  if (rounds.length === 0) return { ok: false, reason: "مفيش جولات فاضلة ليها ماتشات متبقية." };

  // existing changeable matches that are still usable, per round
  const existing: Record<number, Map<string, Match>> = {};
  changeable.forEach((m) => {
    if (!activeSet.has(m.home_clan_id) || !activeSet.has(m.away_clan_id)) return;
    const mp = (existing[m.matchday] ||= new Map());
    const k = pairKey(m.home_clan_id, m.away_clan_id);
    if (!mp.has(k)) mp.set(k, m);
  });

  // ---- capacity per leg and obligations between ORIGINAL clans ----
  const capInit = new Map<string, number>();
  const mustInit = new Map<string, number>();
  for (let leg = 1; leg <= legs; leg++) {
    for (let i = 0; i < activeIds.length; i++) {
      for (let j = i + 1; j < activeIds.length; j++) {
        const k = lk(leg, activeIds[i], activeIds[j]);
        const cap = Math.max(0, 1 - (fixedPair.get(k) ?? 0));
        capInit.set(k, cap);
        if (!replacementIds.has(activeIds[i]) && !replacementIds.has(activeIds[j])) mustInit.set(k, cap);
      }
    }
  }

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
    let nodes = 0;

    const mustDeg = (id: string) => {
      let t = 0;
      mustLeft.forEach((v, k) => { if (v > 0 && k.split("#")[1].split("|").includes(id)) t += v; });
      return t;
    };

    const forwardOk = (pos: number) => {
      if (!strict) return true;
      const rem = order.slice(pos + 1).map((i) => rounds[i]);
      const availNode: Record<string, number> = {};
      rem.forEach((r) => r.free.forEach((id) => { const k = `${r.leg}#${id}`; availNode[k] = (availNode[k] ?? 0) + 1; }));
      const deg: Record<string, number> = {};
      let ok = true;
      mustLeft.forEach((left, k) => {
        if (!ok || left <= 0) return;
        const [legS, pk] = k.split("#");
        const leg = Number(legS);
        const [a, b] = pk.split("|");
        let avail = 0;
        rem.forEach((r) => { if (r.leg === leg && r.freeSet.has(a) && r.freeSet.has(b)) avail++; });
        if (avail < left) ok = false;
        deg[`${leg}#${a}`] = (deg[`${leg}#${a}`] ?? 0) + left;
        deg[`${leg}#${b}`] = (deg[`${leg}#${b}`] ?? 0) + left;
      });
      if (!ok) return false;
      for (const k of Object.keys(deg)) if (deg[k] > (availNode[k] ?? 0)) return false;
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
          acc.forEach(([a, b]) => {
            const k = lk(r.leg, a, b);
            capLeft.set(k, (capLeft.get(k) ?? 0) - 1);
            if ((mustLeft.get(k) ?? 0) > 0) mustLeft.set(k, (mustLeft.get(k) ?? 0) - 1);
          });
          chosen[r.d] = acc.map((p) => [...p] as [string, string]);
          idle[r.d] = [...skipped];
          if (forwardOk(pos) && solveRound(pos + 1)) return true;
          acc.forEach(([a, b]) => {
            const k = lk(r.leg, a, b);
            capLeft.set(k, (capLeft.get(k) ?? 0) + 1);
            if (mustInit.has(k) && (mustLeft.get(k) ?? 0) < (mustInit.get(k) ?? 0)) mustLeft.set(k, (mustLeft.get(k) ?? 0) + 1);
          });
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
          const k = lk(r.leg, a, b);
          if ((capLeft.get(k) ?? 0) <= 0) continue;
          let s = Math.random() * 10;
          if (preferExisting && existing[r.d]?.has(pairKey(a, b))) s += 1000;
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

    if (!forwardOk(-1)) return null;
    if (!solveRound(0)) return null;
    const unmet: [string, string, number][] = [];
    mustLeft.forEach((v, k) => { if (v > 0) { const [a, b] = k.split("#")[1].split("|"); unmet.push([a, b, v]); } });
    return { chosen, idle, unmet };
  };

  // ---- turn a search result into a plan (diff against what exists) ----
  const homeBase: Record<string, number> = {};
  fixed.forEach((m) => (homeBase[m.home_clan_id] = (homeBase[m.home_clan_id] ?? 0) + 1));

  const toPlan = (res: Result, complete: boolean): RebuildPlan => {
    const home = { ...homeBase };
    const keptIds = new Set<string>();
    const roundsOut: Record<number, PlannedMatch[]> = {};
    const add: { matchday: number; home_clan_id: string; away_clan_id: string }[] = [];
    const pending: { d: number; a: string; b: string }[] = [];

    for (const d of Object.keys(res.chosen).map(Number).sort((x, y) => x - y)) {
      roundsOut[d] = [];
      for (const [a, b] of res.chosen[d]) {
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
    pending.forEach(({ d, a, b }) => {
      const aHome = (home[a] ?? 0) <= (home[b] ?? 0);
      const [h, w] = aHome ? [a, b] : [b, a];
      home[h] = (home[h] ?? 0) + 1;
      add.push({ matchday: d, home_clan_id: h, away_clan_id: w });
      roundsOut[d].push({ matchday: d, home: h, away: w });
    });

    const remove = changeable.filter((m) => !keptIds.has(m.id)).map((m) => m.id);
    const changed = new Set<number>();
    add.forEach((m) => changed.add(m.matchday));
    changeable.filter((m) => !keptIds.has(m.id)).forEach((m) => changed.add(m.matchday));

    return {
      ok: true,
      rounds: roundsOut,
      remove,
      add,
      keptCount: keptIds.size,
      idle: res.idle,
      unmet: res.unmet,
      complete,
      changedRounds: Array.from(changed).sort((x, y) => x - y),
    };
  };

  const chrono = rounds.map((_, i) => i);
  const attempts = opts.attempts ?? 40;
  const budget = opts.budget ?? 60000;
  const extra = opts.extra ?? 0;

  let best: RebuildPlan | null = null;
  let successes = 0;
  for (let a = 0; a < attempts; a++) {
    const res = attempt(true, a % 2 === 0, a < 6 ? chrono : shuffle(chrono), budget);
    if (!res) continue;
    const plan = toPlan(res, res.unmet.length === 0);
    if (plan.ok && (!best || !best.ok || plan.keptCount > best.keptCount)) best = plan;
    successes++;
    if (successes > extra) break;
  }
  if (best) return best;

  if (opts.relaxed === false) return { ok: false, reason: "ماقدرتش أظبطها بتغيير الجولات دي بس." };

  // relaxed: fill every round, keep as many required meetings as possible
  let bestRelaxed: Result | null = null;
  for (let a = 0; a < 25; a++) {
    const r = attempt(false, a % 2 === 0, a < 3 ? chrono : shuffle(chrono), budget);
    if (r && (!bestRelaxed || r.unmet.length < bestRelaxed.unmet.length)) bestRelaxed = r;
    if (bestRelaxed && bestRelaxed.unmet.length === 0) break;
  }
  if (!bestRelaxed) {
    return { ok: false, reason: "ماقدرتش أبني جدول للجولات الفاضلة. اتأكد إن الكلانات النشطة 10 وإن علامات الكلانات الجديدة صح." };
  }
  return toPlan(bestRelaxed, false);
}

/**
 * Repairs a schedule with the smallest possible change.
 * It starts from the rounds that actually have a problem (repeated pairing,
 * clan twice, missing match...) and only widens to neighbouring rounds when
 * those alone cannot be fixed. Everything outside stays untouched.
 */
export function repairPlan(clans: Clan[], matches: Match[], replacementIds: Set<string>): RebuildPlan {
  const problems = violationRounds(matches, clans);
  if (problems.size === 0) return { ok: false, reason: "مفيش مشاكل في الجدول." };

  const D = LEG_LEN * repeatsPerPair(matches);
  const editable = new Set<number>();
  for (let d = 1; d <= D; d++) {
    const rm = matches.filter((m) => m.matchday === d);
    if (rm.some((m) => !m.played) || rm.length < 5) editable.add(d);
  }
  problems.forEach((d) => editable.add(d));

  const open = new Set<number>(problems);
  for (let k = 0; k <= D; k++) {
    if (k > 0) {
      problems.forEach((v) => {
        [v - k, v + k].forEach((d) => { if (editable.has(d)) open.add(d); });
      });
    }
    const isLast = open.size >= editable.size;
    const plan = rebuildPlan(clans, matches, replacementIds, {
      openRounds: new Set(open),
      attempts: isLast ? 40 : 8,
      budget: isLast ? 60000 : 12000,
      relaxed: isLast,
      extra: isLast ? 0 : 6,
    });
    if (plan.ok || isLast) return plan;
  }
  return { ok: false, reason: "ماقدرتش أصلّح الجدول." };
}

/** best guess of which active clans came in as replacements for withdrawn ones */
export function guessReplacements(clans: Clan[], matches: Match[]): string[] {
  const active = clans.filter((c) => !c.withdrawn);
  const dates = matches.map((m) => m.created_at).filter(Boolean).sort() as string[];
  const first = dates[0];
  let g = first ? active.filter((c) => c.created_at && c.created_at > first).map((c) => c.id) : [];
  if (g.length === 0) {
    const playedBy = new Set<string>();
    matches.filter((m) => m.played).forEach((m) => { playedBy.add(m.home_clan_id); playedBy.add(m.away_clan_id); });
    if (playedBy.size > 0) g = active.filter((c) => !playedBy.has(c.id)).map((c) => c.id);
  }
  return g;
}
