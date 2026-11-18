"use client";

import { useMemo, useState } from "react";
import { ShieldCheck, AlertTriangle, RefreshCw, CheckCircle2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Clan, Division, Match } from "@/lib/types";
import { findDuplicates, violationRounds, legOf } from "@/lib/fixtureCheck";
import { repairPlan, guessReplacements, RebuildPlan } from "@/lib/rebuildFixtures";
import { SectionCard } from "./ui";

const RED = "#E8737A";

/**
 * Finds repeated pairings (the same two clans meeting twice in one leg) and
 * other broken rounds, then repairs them while touching as few rounds as possible.
 */
export default function DuplicateFixer({
  division, clans, matches, onChanged,
}: {
  division: Division;
  clans: Clan[];
  matches: Match[];
  onChanged: () => void;
}) {
  const supabase = createClient();
  const active = useMemo(() => clans.filter((c) => !c.withdrawn), [clans]);
  const dups = useMemo(() => findDuplicates(matches, clans), [matches, clans]);
  const bad = useMemo(() => Array.from(violationRounds(matches, clans)).sort((a, b) => a - b), [matches, clans]);

  const guess = useMemo(() => guessReplacements(clans, matches), [clans, matches]);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const replacements = picked ?? new Set(guess);

  const [plan, setPlan] = useState<RebuildPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (matches.length === 0) return null;

  const name = (id: string) => clans.find((c) => c.id === id)?.name ?? "—";
  const matchById = (id: string) => matches.find((m) => m.id === id);
  const legName = (leg: number) => (leg === 1 ? "الدور الأول" : "الدور الثاني");
  const healthy = dups.length === 0 && bad.length === 0;

  const toggle = (id: string) => {
    const next = new Set(replacements);
    next.has(id) ? next.delete(id) : next.add(id);
    setPicked(next);
    setPlan(null);
  };

  const compute = () => {
    setError(null);
    setDone(null);
    setPlan(repairPlan(clans, matches, replacements));
  };

  const apply = async () => {
    if (!plan || !plan.ok) return;
    setBusy(true);
    setError(null);
    for (let i = 0; i < plan.remove.length; i += 40) {
      const { error } = await supabase.from("matches").delete().in("id", plan.remove.slice(i, i + 40));
      if (error) { setError(error.message); setBusy(false); onChanged(); return; }
    }
    if (plan.add.length > 0) {
      const rows = plan.add.map((m) => ({ ...m, division_id: division.id, played: false }));
      const { error } = await supabase.from("matches").insert(rows);
      if (error) { setError(error.message); setBusy(false); onChanged(); return; }
    }
    setDone(`اتصلح. اتغيرت الجولات ${plan.changedRounds.join("، ")} بس.`);
    setPlan(null);
    setBusy(false);
    onChanged();
  };

  // what actually changes, grouped by round
  const changes: Record<number, { removed: string[]; added: string[] }> = {};
  if (plan?.ok) {
    plan.remove.forEach((id) => {
      const m = matchById(id);
      if (m) (changes[m.matchday] ||= { removed: [], added: [] }).removed.push(`${name(m.home_clan_id)} × ${name(m.away_clan_id)}`);
    });
    plan.add.forEach((m) => {
      (changes[m.matchday] ||= { removed: [], added: [] }).added.push(`${name(m.home_clan_id)} × ${name(m.away_clan_id)}`);
    });
  }

  if (healthy && !done) {
    return (
      <SectionCard className="p-4">
        <p className="text-xs flex items-center gap-2" style={{ color: "var(--accent-hi)" }}>
          <ShieldCheck size={15} /> مفيش مواجهات متكررة ولا جولات ناقصة في الجدول ✓
        </p>
      </SectionCard>
    );
  }

  return (
    <SectionCard className="p-4">
      <h3 className="font-ar font-bold text-sm flex items-center gap-2 mb-1.5">
        <ShieldCheck size={15} style={{ color: "var(--accent)" }} /> كشف وإصلاح المواجهات المتكررة
      </h3>

      {done && (
        <p className="text-xs mb-3 flex items-center gap-1.5" style={{ color: "var(--accent-hi)" }}>
          <CheckCircle2 size={13} /> {done}
        </p>
      )}
      {error && <p className="text-xs mb-3" style={{ color: RED }}>{error}</p>}

      {dups.length > 0 && (
        <div className="mb-3 p-3 rounded-xl space-y-1"
          style={{ background: "rgba(232,115,122,0.07)", border: "1px solid rgba(232,115,122,0.3)" }}>
          <p className="font-ar font-bold text-[12px]" style={{ color: RED }}>
            مواجهات متكررة في نفس الدور ({dups.length}):
          </p>
          {dups.map((d, i) => (
            <p key={i} className="text-[12px]">
              <strong>{name(d.a)}</strong> × <strong>{name(d.b)}</strong>
              <span style={{ color: "var(--muted)" }}> — الجولات {d.rounds.join(" و ")} ({legName(d.leg)})</span>
              {!d.fixable && <span style={{ color: RED }}> · الاتنين اتلعبوا</span>}
            </p>
          ))}
        </div>
      )}

      {bad.length > 0 && (
        <p className="text-[11px] mb-3" style={{ color: "var(--muted)" }}>
          جولات محتاجة تظبيط: <strong style={{ color: "var(--parchment)" }}>{bad.join("، ")}</strong>
          {" "}({legName(legOf(bad[0]))}{legOf(bad[bad.length - 1]) !== legOf(bad[0]) ? " وما بعده" : ""})
        </p>
      )}

      {!plan && active.length === 10 && (
        <>
          <p className="text-[11px] mb-1.5" style={{ color: "var(--muted)" }}>
            الكلانات الجديدة (اللي دخلت مكان منسحبين) — عدّلها لو الاختيار غلط:
          </p>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {active.map((c) => {
              const on = replacements.has(c.id);
              return (
                <button key={c.id} onClick={() => toggle(c.id)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-semibold"
                  style={on
                    ? { background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-hi)" }
                    : { border: "1px solid var(--hairline)", color: "var(--muted)" }}>
                  {on ? "✓ " : ""}{c.name}
                </button>
              );
            })}
          </div>
        </>
      )}

      {active.length !== 10 && (
        <p className="text-xs mb-3 flex items-center gap-1.5" style={{ color: RED }}>
          <AlertTriangle size={13} /> الدرجة فيها {active.length} كلان نشط. لازم يكونوا 10 عشان الإصلاح يشتغل.
        </p>
      )}

      {plan && !plan.ok && (
        <p className="text-xs mb-3 flex items-center gap-1.5" style={{ color: RED }}>
          <AlertTriangle size={13} /> {plan.reason}
        </p>
      )}

      {plan?.ok && (
        <div className="mb-3">
          <p className="text-xs mb-2" style={{ color: plan.complete ? "var(--accent-hi)" : RED }}>
            {plan.complete ? "الإصلاح كامل: " : "الإصلاح ناقص: "}
            هيتغير {plan.changedRounds.length} جولة بس ({plan.changedRounds.join("، ")}): هيتشال {plan.remove.length} ماتش
            ويتضاف {plan.add.length}. باقي الجدول زي ما هو.
          </p>
          {plan.unmet.length > 0 && (
            <p className="text-[11px] mb-2" style={{ color: RED }}>
              مواجهات ماقدرتش أحطها: {plan.unmet.map(([a, b]) => `${name(a)} × ${name(b)}`).join("، ")}.
              جرّب تعدّل علامات الكلانات الجديدة.
            </p>
          )}
          <div className="max-h-60 overflow-y-auto rounded-xl p-2.5 space-y-2.5"
            style={{ background: "var(--panel-hi)", border: "1px solid var(--hairline)" }}>
            {Object.keys(changes).map(Number).sort((a, b) => a - b).map((d) => (
              <div key={d}>
                <p className="font-ar font-bold text-[11px] mb-0.5" style={{ color: "var(--accent)" }}>الجولة {d}</p>
                {changes[d].removed.map((t, i) => (
                  <p key={"r" + i} className="text-[12px] truncate line-through" style={{ color: RED }}>− {t}</p>
                ))}
                {changes[d].added.map((t, i) => (
                  <p key={"a" + i} className="text-[12px] truncate" style={{ color: "var(--accent-hi)" }}>+ {t}</p>
                ))}
              </div>
            ))}
          </div>
          <p className="text-[10px] mt-2" style={{ color: "var(--muted)" }}>
            الماتشات اللي اتغيرت بتفقد المنظم بتاعها، فوزّعهم تاني من تبويب المنظمين.
          </p>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {plan?.ok ? (
          <>
            <button onClick={apply} disabled={busy}
              className="px-3.5 py-2 rounded-xl text-xs font-bold disabled:opacity-50"
              style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-hi)" }}>
              {busy ? "…" : "تأكيد وتطبيق"}
            </button>
            <button onClick={compute} disabled={busy}
              className="px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ border: "1px solid var(--hairline)", color: "var(--parchment)" }}>
              <RefreshCw size={12} /> حل تاني
            </button>
            <button onClick={() => setPlan(null)} className="px-3 py-2 text-xs" style={{ color: "var(--muted)" }}>إلغاء</button>
          </>
        ) : (
          <button onClick={compute} disabled={active.length !== 10 || healthy}
            className="px-3.5 py-2 rounded-xl text-xs font-bold disabled:opacity-40"
            style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-hi)" }}>
            حل المشكلة بأقل تغيير
          </button>
        )}
      </div>
    </SectionCard>
  );
}
