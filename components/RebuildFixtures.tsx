"use client";

import { useMemo, useState } from "react";
import { Wand2, RefreshCw, AlertTriangle, CheckCircle2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Clan, Division, Match } from "@/lib/types";
import { rebuildPlan, RebuildPlan } from "@/lib/rebuildFixtures";
import { SectionCard } from "./ui";

const RED = "#E8737A";

/**
 * One-click repair for a messy running league: rebuilds every UNPLAYED match.
 * Played matches are never touched.
 */
export default function RebuildFixtures({
  division, clans, matches, onChanged,
}: {
  division: Division;
  clans: Clan[];
  matches: Match[];
  onChanged: () => void;
}) {
  const supabase = createClient();
  const active = useMemo(() => clans.filter((c) => !c.withdrawn), [clans]);

  // best guess of which clans came in as replacements
  const guess = useMemo(() => {
    const dates = matches.map((m) => m.created_at).filter(Boolean).sort() as string[];
    const first = dates[0];
    let g = first ? active.filter((c) => c.created_at && c.created_at > first).map((c) => c.id) : [];
    if (g.length === 0) {
      const playedBy = new Set<string>();
      matches.filter((m) => m.played).forEach((m) => { playedBy.add(m.home_clan_id); playedBy.add(m.away_clan_id); });
      if (playedBy.size > 0) g = active.filter((c) => !playedBy.has(c.id)).map((c) => c.id);
    }
    return g;
  }, [active, matches]);

  const [picked, setPicked] = useState<Set<string> | null>(null);
  const replacements = picked ?? new Set(guess);
  const [plan, setPlan] = useState<RebuildPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (matches.length === 0) return null;

  const name = (id: string) => clans.find((c) => c.id === id)?.name ?? "—";
  const toggle = (id: string) => {
    const next = new Set(replacements);
    next.has(id) ? next.delete(id) : next.add(id);
    setPicked(next);
    setPlan(null);
  };

  const compute = () => {
    setError(null);
    setDone(null);
    setPlan(rebuildPlan(clans, matches, replacements));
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
    setDone(`اتطبق: اتحذف ${plan.remove.length} ماتش واتضاف ${plan.add.length}، وفضل ${plan.keptCount} زي ما هو.`);
    setPlan(null);
    setBusy(false);
    onChanged();
  };

  return (
    <SectionCard className="p-4">
      <h3 className="font-ar font-bold text-sm flex items-center gap-2 mb-1.5">
        <Wand2 size={15} style={{ color: "var(--accent)" }} /> إعادة ضبط باقي الجدول تلقائي
      </h3>
      <p className="text-xs leading-relaxed mb-3" style={{ color: "var(--muted)" }}>
        بتقرا الجدول الحالي وتعيد بناء الماتشات اللي لسه ما اتلعبتش بحيث كل جولة تكتمل، ومفيش كلان يلعب
        مرتين في الجولة، ومفيش مواجهة تتكرر، والكلانات الأصلية تقابل بعض العدد الصح. <strong style={{ color: "var(--parchment)" }}>
        الماتشات اللي اتلعبت ونتايجها مش بتتلمس.</strong> وأي ماتش سليم موجود فعلًا بيفضل زي ما هو.
      </p>

      {done && (
        <p className="text-xs mb-3 flex items-center gap-1.5" style={{ color: "var(--accent-hi)" }}>
          <CheckCircle2 size={13} /> {done}
        </p>
      )}
      {error && <p className="text-xs mb-3" style={{ color: RED }}>{error}</p>}

      {active.length !== 10 && (
        <p className="text-xs mb-3 flex items-center gap-1.5" style={{ color: RED }}>
          <AlertTriangle size={13} /> الدرجة فيها {active.length} كلان نشط. لازم يكونوا 10.
        </p>
      )}

      <p className="font-ar font-bold text-[12px] mb-1.5">علّم الكلانات الجديدة (اللي دخلت مكان منسحبين):</p>
      <div className="flex flex-wrap gap-1.5 mb-3">
        {active.map((c) => {
          const on = replacements.has(c.id);
          return (
            <button key={c.id} onClick={() => toggle(c.id)}
              className="px-3 py-1.5 rounded-full text-[12px] font-semibold"
              style={on
                ? { background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-hi)" }
                : { border: "1px solid var(--hairline)", color: "var(--muted)" }}>
              {on ? "✓ " : ""}{c.name}
            </button>
          );
        })}
      </div>
      <p className="text-[10px] mb-3" style={{ color: "var(--muted)" }}>
        الاختيار الأوتوماتيك مبني على تاريخ إضافة الكلان. لو غلط، صلّحه من هنا قبل ما تعرض الخطة.
      </p>

      {plan && !plan.ok && (
        <p className="text-xs mb-3 flex items-center gap-1.5" style={{ color: RED }}>
          <AlertTriangle size={13} /> {plan.reason}
        </p>
      )}

      {plan?.ok && (
        <div className="mb-3">
          <p className="text-xs mb-2" style={{ color: plan.complete ? "var(--accent-hi)" : RED }}>
            {plan.complete ? "الخطة كاملة: " : "الخطة ناقصة: "}
            هيتحذف {plan.remove.length} ماتش، هيتضاف {plan.add.length}، وهيفضل {plan.keptCount} زي ما هو.
          </p>
          {plan.unmet.length > 0 && (
            <div className="text-[11px] mb-2 p-2.5 rounded-xl" style={{ background: "rgba(232,115,122,0.07)", border: "1px solid rgba(232,115,122,0.3)", color: RED }}>
              مواجهات ماقدرتش أحطها: {plan.unmet.map(([a, b, n]) => `${name(a)} × ${name(b)}${n > 1 ? ` (${n})` : ""}`).join("، ")}.
              غالبًا فيه كلان متعلّم غلط كجديد أو أصلي. جرّب تعدّل العلامات.
            </div>
          )}
          <div className="max-h-64 overflow-y-auto rounded-xl p-2.5 space-y-2.5"
            style={{ background: "var(--panel-hi)", border: "1px solid var(--hairline)" }}>
            {Object.keys(plan.rounds).map(Number).sort((a, b) => a - b).map((d) => (
              <div key={d}>
                <p className="font-ar font-bold text-[11px] mb-0.5" style={{ color: "var(--accent)" }}>
                  الجولة {d}
                  {(plan.idle[d]?.length ?? 0) > 0 && (
                    <span className="font-normal" style={{ color: "var(--muted)" }}>
                      {" "}· بيريح: {plan.idle[d].map(name).join("، ")}
                    </span>
                  )}
                </p>
                {plan.rounds[d].map((m, i) => (
                  <p key={i} className="text-[12px] truncate">
                    {name(m.home)} <span style={{ color: "var(--muted)" }}>×</span> {name(m.away)}
                    {!m.existingId && <span className="text-[9px] mr-1.5 font-bold" style={{ color: "var(--accent-hi)" }}> جديد</span>}
                  </p>
                ))}
              </div>
            ))}
          </div>
          <p className="text-[10px] mt-2" style={{ color: "var(--muted)" }}>
            الماتشات الجديدة بتتضاف من غير منظم، فوزّعهم من تبويب المنظمين بعد التطبيق.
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
              <RefreshCw size={12} /> خطة تانية
            </button>
            <button onClick={() => setPlan(null)} className="px-3 py-2 text-xs" style={{ color: "var(--muted)" }}>إلغاء</button>
          </>
        ) : (
          <button onClick={compute} disabled={active.length !== 10}
            className="px-3.5 py-2 rounded-xl text-xs font-bold disabled:opacity-40"
            style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-hi)" }}>
            اعرض الجدول المقترح
          </button>
        )}
      </div>
    </SectionCard>
  );
}
