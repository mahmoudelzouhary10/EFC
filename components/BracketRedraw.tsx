"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { Shuffle, RotateCcw, Lock, AlertTriangle, Save } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Clan, Cup, CupGroup, CupGroupClan, CupMatch } from "@/lib/types";
import { buildKnockoutSlots, getSeededQualifiers } from "@/lib/cup";
import { SectionCard } from "./ui";

const RED = "#E8737A";
const QF_SLOTS = [1, 2, 3, 4];

/**
 * Redraw / hand-edit the quarter-final pairings. Works only while no knockout
 * match has been played, so no result is ever touched.
 * draft = 8 entries: [s1.home, s1.away, s2.home, s2.away, ...]
 */
export default function BracketRedraw({
  cup, groups, groupClans, cupMatches, allClans, onChanged,
}: {
  cup: Cup;
  groups: CupGroup[];
  groupClans: CupGroupClan[];
  cupMatches: CupMatch[];
  allClans: Clan[];
  onChanged: () => void;
}) {
  const supabase = createClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const ko = useMemo(() => cupMatches.filter((m) => m.round !== "group"), [cupMatches]);
  const qfs = useMemo(() => QF_SLOTS.map((s) => ko.find((m) => m.slot === s)), [ko]);
  const anyPlayed = ko.some((m) => m.played);

  const current = useMemo(
    () => qfs.flatMap((m) => [m?.home_clan_id ?? "", m?.away_clan_id ?? ""]),
    [qfs]
  );
  const [draft, setDraft] = useState<string[]>(current);
  useEffect(() => setDraft(current), [current]);

  const name = (id: string) => {
    const c = allClans.find((x) => x.id === id);
    return c ? c.name + (c.withdrawn ? " (منسحب)" : "") : "—";
  };
  const dirty = draft.some((v, i) => v !== current[i]);
  const pool = current.filter(Boolean); // the 8 qualifiers

  /** choosing a clan that sits in another place swaps the two places */
  const pick = (idx: number, clanId: string) => {
    setDone(null);
    setDraft((d) => {
      const n = [...d];
      const j = n.indexOf(clanId);
      if (j >= 0) n[j] = n[idx];
      n[idx] = clanId;
      return n;
    });
  };

  const randomize = () => {
    setDone(null);
    const a = [...pool];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    setDraft(a);
  };

  const resetSeeding = () => {
    setDone(null);
    const seeded = getSeededQualifiers(groups, groupClans, cupMatches, allClans);
    const slots = buildKnockoutSlots(seeded).filter((s) => s.round === "quarter_final");
    const arr = slots.flatMap((s) => [s.home ?? "", s.away ?? ""]);
    // only use it if it contains the very same clans (otherwise keep the draft)
    if (arr.every(Boolean) && new Set(arr).size === 8 && arr.every((c) => pool.includes(c))) setDraft(arr);
    else setError("الترتيب الأصلي مش متاح بنفس الكلانات الحالية (ممكن حصل استبدال). عدّل بإيدك.");
  };

  const save = async () => {
    setBusy(true); setError(null);
    for (let i = 0; i < 4; i++) {
      const m = qfs[i];
      if (!m) continue;
      const { error } = await supabase.from("cup_matches")
        .update({ home_clan_id: draft[i * 2], away_clan_id: draft[i * 2 + 1] }).eq("id", m.id);
      if (error) { setError(error.message); setBusy(false); onChanged(); return; }
    }
    setDone("اتحفظت القرعة الجديدة للبراكيت.");
    setBusy(false);
    onChanged();
  };

  const sel = "w-full rounded-lg px-2 py-1.5 text-[12px] bg-obsidian focus:outline-none";

  return (
    <SectionCard className="p-4 mt-6">
      <h3 className="font-ar font-bold text-sm flex items-center gap-2 mb-1.5">
        <Shuffle size={15} style={{ color: "var(--accent)" }} /> إعادة قرعة البراكيت
      </h3>

      {anyPlayed ? (
        <p className="text-xs leading-relaxed flex items-start gap-1.5" style={{ color: "var(--muted)" }}>
          <Lock size={13} className="shrink-0 mt-0.5" />
          فيه ماتش في الدور الإقصائي اتلعب، فالقرعة مقفولة عشان النتايج ما تتلغبطش. تقدر تبدّل كلان بكلان من
          «استبدال كلان في الكأس».
        </p>
      ) : qfs.some((m) => !m) ? (
        <p className="text-xs" style={{ color: RED }}>البراكيت مش مكتمل — مفيش 4 ماتشات في دور الـ8.</p>
      ) : (
        <>
          <p className="text-xs leading-relaxed mb-3" style={{ color: "var(--muted)" }}>
            اعمل قرعة عشوائية جديدة، أو رتّب المواجهات بإيدك (لو اخترت كلان موجود في مكان تاني بيتبدّلوا).
            التغيير ما بيتحفظش غير لما تدوس «حفظ».
          </p>
          {error && (
            <p className="text-xs mb-3 flex items-start gap-1.5" style={{ color: RED }}>
              <AlertTriangle size={13} className="shrink-0 mt-0.5" /> {error}
            </p>
          )}
          {done && <p className="text-xs mb-3" style={{ color: "var(--accent-hi)" }}>{done}</p>}

          <div className="space-y-2 mb-3">
            {QF_SLOTS.map((s, i) => (
              <div key={s} className="grid grid-cols-[auto_1fr_auto_1fr] gap-1.5 items-center">
                <span className="font-data text-[10px] w-5 text-center" style={{ color: "var(--muted)" }}>{s}</span>
                {[0, 1].map((side) => (
                  <Fragment key={`${s}-${side}`}>
                    {side === 1 && <span className="text-[11px]" style={{ color: "var(--muted)" }}>×</span>}
                    <select value={draft[i * 2 + side]} disabled={busy}
                      onChange={(e) => pick(i * 2 + side, e.target.value)}
                      className={sel} style={{ border: "1px solid var(--hairline)", color: "var(--parchment)" }}>
                      {pool.map((c) => <option key={c} value={c}>{name(c)}</option>)}
                    </select>
                  </Fragment>
                ))}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button onClick={randomize} disabled={busy}
              className="px-3 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-hi)" }}>
              <Shuffle size={13} /> قرعة عشوائية
            </button>
            <button onClick={resetSeeding} disabled={busy}
              className="px-3 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ border: "1px solid var(--hairline)", color: "var(--muted)" }}>
              <RotateCcw size={13} /> الترتيب الأصلي (بالمراكز)
            </button>
            <button onClick={save} disabled={busy || !dirty}
              className="px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-40 mr-auto"
              style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-hi)" }}>
              <Save size={13} /> {busy ? "…" : "حفظ"}
            </button>
          </div>
        </>
      )}
    </SectionCard>
  );
}
