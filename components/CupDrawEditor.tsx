"use client";

import { useMemo, useState } from "react";
import { Shuffle, Lock, AlertTriangle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Clan, Cup, CupGroup, CupGroupClan, CupMatch } from "@/lib/types";
import { groupRounds } from "@/lib/cup";
import { SectionCard } from "./ui";

const RED = "#E8737A";

/**
 * Edit the cup draw after it was made: move a clan to another group, or swap
 * two clans between groups. A group that already has a played match is locked
 * (its results are never touched). The fixtures of an edited group are rebuilt
 * into real rounds.
 */
export default function CupDrawEditor({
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
  const [pending, setPending] = useState<{ clanId: string; from: string; value: string } | null>(null);

  const name = (id: string) => {
    const c = allClans.find((x) => x.id === id);
    return c ? c.name + (c.withdrawn ? " (منسحب)" : "") : "—";
  };

  const members = useMemo(() => {
    const m: Record<string, string[]> = {};
    groups.forEach((g) => (m[g.id] = groupClans.filter((gc) => gc.group_id === g.id).map((gc) => gc.clan_id)));
    return m;
  }, [groups, groupClans]);

  const locked = useMemo(() => {
    const s = new Set<string>();
    cupMatches.forEach((m) => { if (m.round === "group" && m.played && m.group_id) s.add(m.group_id); });
    return s;
  }, [cupMatches]);

  const groupName = (id: string) => groups.find((g) => g.id === id)?.name ?? "";

  /** replace a group's roster and rebuild its (all unplayed) fixtures */
  const rebuild = async (gid: string, ids: string[]) => {
    const del = await supabase.from("cup_group_clans").delete().eq("group_id", gid);
    if (del.error) throw del.error;
    const ins = await supabase.from("cup_group_clans").insert(ids.map((c) => ({ group_id: gid, clan_id: c })));
    if (ins.error) throw ins.error;
    const dm = await supabase.from("cup_matches").delete().eq("cup_id", cup.id).eq("group_id", gid).eq("round", "group");
    if (dm.error) throw dm.error;
    const rows = groupRounds([...ids].sort()).flatMap((pairs, r) =>
      pairs.map(([h, a]) => ({
        cup_id: cup.id, group_id: gid, round: "group", matchday: r + 1,
        home_clan_id: h, away_clan_id: a, played: false,
      })));
    const im = await supabase.from("cup_matches").insert(rows);
    if (im.error) throw im.error;
  };

  const apply = async () => {
    if (!pending) return;
    const { clanId, from, value } = pending;
    setBusy(true); setError(null); setDone(null);
    try {
      if (value.startsWith("m:")) {
        const to = value.slice(2);
        await rebuild(from, members[from].filter((c) => c !== clanId));
        await rebuild(to, [...members[to], clanId]);
        setDone(`${name(clanId)} اتنقل إلى ${groupName(to)}.`);
      } else {
        const other = value.slice(2);
        const to = groups.find((g) => members[g.id].includes(other))!.id;
        await rebuild(from, members[from].map((c) => (c === clanId ? other : c)));
        await rebuild(to, members[to].map((c) => (c === other ? clanId : c)));
        setDone(`${name(clanId)} و${name(other)} اتبدّلوا.`);
      }
    } catch (e) {
      setError((e as { message?: string }).message ?? "حصل خطأ — حدّث الصفحة وراجع المجموعات.");
    }
    setPending(null); setBusy(false); onChanged();
  };

  const sel = "rounded-lg px-2 py-1 text-[11px] bg-obsidian focus:outline-none";

  const describe = () => {
    if (!pending) return "";
    const v = pending.value;
    if (v.startsWith("m:")) return `نقل ${name(pending.clanId)} من ${groupName(pending.from)} إلى ${groupName(v.slice(2))}`;
    return `تبديل ${name(pending.clanId)} مع ${name(v.slice(2))}`;
  };

  return (
    <SectionCard className="p-4 mt-6">
      <h3 className="font-ar font-bold text-sm flex items-center gap-2 mb-1.5">
        <Shuffle size={15} style={{ color: "var(--accent)" }} /> تعديل قرعة المجموعات
      </h3>
      <p className="text-xs leading-relaxed mb-3" style={{ color: "var(--muted)" }}>
        انقل كلان لمجموعة تانية أو بدّله مع كلان من مجموعة تانية. الماتشات في المجموعتين بتتعمل من جديد
        في جولات حقيقية. المجموعة اللي فيها ماتش اتلعب مقفولة 🔒 ونتايجها ما بتتلمسش.
      </p>
      {done && <p className="text-xs mb-3" style={{ color: "var(--accent-hi)" }}>{done}</p>}
      {error && (
        <p className="text-xs mb-3 flex items-start gap-1.5" style={{ color: RED }}>
          <AlertTriangle size={13} className="shrink-0 mt-0.5" /> {error}
        </p>
      )}

      <div className="space-y-3">
        {groups.map((g) => {
          const isLocked = locked.has(g.id);
          return (
            <div key={g.id} className="rounded-xl p-3" style={{ border: "1px solid var(--hairline)" }}>
              <p className="font-ar font-bold text-xs mb-2 flex items-center gap-1.5">
                {g.name}
                <span className="font-data text-[10px]" style={{ color: "var(--muted)" }}>{members[g.id]?.length ?? 0} كلان</span>
                {isLocked && <Lock size={11} style={{ color: "var(--muted)" }} />}
              </p>
              <div className="space-y-1.5">
                {(members[g.id] ?? []).map((cid) => {
                  const canMove = !isLocked && !busy;
                  return (
                    <div key={cid} className="flex items-center gap-2">
                      <span className="flex-1 text-[12px] truncate">{name(cid)}</span>
                      <select disabled={!canMove} value=""
                        onChange={(e) => e.target.value && setPending({ clanId: cid, from: g.id, value: e.target.value })}
                        className={sel} style={{ border: "1px solid var(--hairline)", color: "var(--muted)", maxWidth: "55%" }}>
                        <option value="">{isLocked ? "مقفول" : "نقل / تبديل…"}</option>
                        {groups.filter((o) => o.id !== g.id && !locked.has(o.id)).map((o) => (
                          <optgroup key={o.id} label={o.name}>
                            {members[g.id].length > 3 && <option value={`m:${o.id}`}>انقله إلى {o.name}</option>}
                            {(members[o.id] ?? []).map((oc) => (
                              <option key={oc} value={`s:${oc}`}>بدّله مع {name(oc)}</option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {pending && (
        <div className="rounded-xl p-3 mt-3" style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-line)" }}>
          <p className="text-xs mb-2.5 leading-relaxed">{describe()} — ماتشات المجموعتين هتتعمل من جديد. متأكد؟</p>
          <div className="flex gap-2">
            <button onClick={apply} disabled={busy}
              className="px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-50"
              style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-hi)" }}>
              {busy ? "…" : "تأكيد"}
            </button>
            <button onClick={() => setPending(null)} className="px-3 py-2 text-xs" style={{ color: "var(--muted)" }}>إلغاء</button>
          </div>
        </div>
      )}
    </SectionCard>
  );
}
