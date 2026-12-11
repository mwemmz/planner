import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const css = (n, f) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || f;
const D = 864e5;
const day = (s) => new Date(s + "T00:00:00").getTime();
const lab = (t) => new Date(t).toLocaleDateString("en-GB", { month: "short", year: "2-digit" });

export default function PaceChart({ api, id }) {
  const p = api.pace(id);
  if (!p) return null;
  const s = day(p.start), e = day(p.end), t = day(p.today);
  const n = 24, rows = [];
  for (let i = 0; i <= n; i++) {
    const x = s + ((e - s) * i) / n;
    const row = { x, plan: Math.round(p.total * (i / n) * 10) / 10 };
    if (x <= t) row.done = p.doneDates.filter((d) => day(d) <= x).length;
    rows.push(row);
  }
  rows.push({ x: t, plan: Math.round(p.total * Math.min(1, Math.max(0, (t - s) / Math.max(D, e - s))) * 10) / 10, done: p.done });
  rows.sort((a, b) => a.x - b.x);
  const acc = css("--acc", "#ff6a1a"), mute = css("--mute", "#888"), line = css("--line", "#333");
  return (
    <div style={{ width: "100%", height: 190 }} role="img" aria-label={`Steps done ${p.done} of ${p.total}, compared with the plan`}>
      <ResponsiveContainer>
        <ComposedChart data={rows} margin={{ top: 6, right: 8, left: -22, bottom: 0 }}>
          <defs><linearGradient id="gdn" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={acc} stopOpacity=".5" /><stop offset="100%" stopColor={acc} stopOpacity="0" /></linearGradient></defs>
          <CartesianGrid stroke={line} strokeDasharray="3 5" vertical={false} />
          <XAxis dataKey="x" type="number" scale="time" domain={[s, e]} tickFormatter={lab} tick={{ fill: mute, fontSize: 11 }} tickLine={false} axisLine={false} tickCount={4} />
          <YAxis allowDecimals={false} domain={[0, Math.max(1, p.total)]} tick={{ fill: mute, fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
          <Tooltip labelFormatter={lab} formatter={(v, k) => [v, k === "plan" ? "Where you should be" : "Steps done"]} contentStyle={{ background: css("--s1", "#1c1c1f"), border: "1px solid " + line, borderRadius: 12, color: css("--ink", "#fff") }} />
          <Line dataKey="plan" stroke={mute} strokeDasharray="5 5" dot={false} strokeWidth={2} isAnimationActive={false} />
          <Area dataKey="done" stroke={acc} strokeWidth={3} fill="url(#gdn)" dot={false} connectNulls />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
