"use client";

import React from "react";

/** One hue for the data (brand green), gray for «the week before». Text never takes the data colour. */
export const ACCENT = "#167d4f";
export const PREVIOUS = "#a9b8b1";

export function Card({ title, hint, children, aside }: { title: string; hint?: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          {hint && <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{hint}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Legend({ items }: { items: { color: string; label: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: i.color }} aria-hidden="true" />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export const Empty = ({ text }: { text: string }) => (
  <p className="rounded-xl bg-slate-50 px-3 py-4 text-center text-xs text-slate-600">{text}</p>
);

/** Shows `text` above the mark on hover, keyboard focus and tap. */
function Tip({ text }: { text: string }) {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
    >
      {text}
    </span>
  );
}

const barHeight = (v: number, max: number) => (v > 0 ? `${Math.max((v / max) * 100, 3)}%` : "0%");

/** Views of every day next to the same day a week earlier. */
export function PairedColumns({ days, labels }: { days: { label: string; value: number | null; prev: number }[]; labels: [string, string] }) {
  const max = Math.max(1, ...days.flatMap((d) => [d.value ?? 0, d.prev]));
  return (
    <div className="grid grid-cols-7 gap-1 sm:gap-2">
      {days.map((d) => (
        <div
          key={d.label}
          tabIndex={0}
          role="img"
          aria-label={`${d.label}: ${labels[0]} ${d.value ?? "—"}, ${labels[1]} ${d.prev}`}
          className="group relative rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-[#167d4f]"
        >
          <Tip text={`${d.value ?? "—"} / ${d.prev}`} />
          <div className="flex h-32 items-end justify-center gap-0.5 border-b border-slate-200">
            <div className="flex h-full w-1/3 max-w-[20px] flex-col justify-end">
              <div className="rounded-t" style={{ height: barHeight(d.prev, max), background: PREVIOUS }} />
            </div>
            <div className="flex h-full w-1/3 max-w-[20px] flex-col justify-end">
              <div className="rounded-t" style={{ height: barHeight(d.value ?? 0, max), background: ACCENT }} />
            </div>
          </div>
          <div className="mt-1.5 text-center text-[11px] text-slate-600">{d.label}</div>
          <div className="text-center text-xs font-bold tabular-nums text-slate-900">{d.value ?? "–"}</div>
        </div>
      ))}
    </div>
  );
}

/** Eight weeks of one number; the week of the report is in the accent colour. */
export function MiniColumns({ title, points }: { title: string; points: { label: string; value: number }[] }) {
  const max = Math.max(1, ...points.map((p) => p.value));
  const last = points[points.length - 1];
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-slate-600">{title}</span>
        <span className="text-base font-bold text-slate-900">{last?.value ?? 0}</span>
      </div>
      <div className="mt-2 flex h-16 items-stretch gap-1 border-b border-slate-200">
        {points.map((p, i) => (
          <div
            key={p.label}
            tabIndex={0}
            role="img"
            aria-label={`${p.label}: ${p.value}`}
            className="group relative flex flex-1 flex-col justify-end outline-none focus-visible:ring-2 focus-visible:ring-[#167d4f]"
          >
            <Tip text={`${p.label}: ${p.value}`} />
            <div className="rounded-t" style={{ height: barHeight(p.value, max), background: i === points.length - 1 ? ACCENT : PREVIOUS }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-slate-500">
        <span>{points[0]?.label}</span>
        <span>{last?.label}</span>
      </div>
    </div>
  );
}

/** A horizontal bar with its value at the end; `share` is 0..1 of the widest bar. */
export function Bar({ share }: { share: number }) {
  return (
    <div className="h-2.5 w-full">
      <div className="h-full rounded-r" style={{ width: `${Math.max(share * 100, 2)}%`, background: ACCENT }} />
    </div>
  );
}

/** Price over the stored weeks. A week without enough listings is a gap, not a guess. */
export function PriceLine({ points, format }: { points: { label: string; value: number | null }[]; format: (v: number) => string }) {
  const values = points.map((p) => p.value).filter((v): v is number => v !== null);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = (high - low) * 0.2 || high * 0.05 || 1;
  const [W, H] = [240, 64];
  const x = (i: number) => (points.length === 1 ? W / 2 : 6 + (i / (points.length - 1)) * (W - 12));
  const y = (v: number) => H - 6 - ((v - (low - pad)) / (high - low + 2 * pad)) * (H - 12);
  const segments: string[] = [];
  let open = false;
  points.forEach((p, i) => {
    if (p.value === null) {
      open = false;
      return;
    }
    segments.push(`${open ? "L" : "M"}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`);
    open = true;
  });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full overflow-visible" role="img" aria-label={points.map((p) => `${p.label}: ${p.value === null ? "—" : format(p.value)}`).join("; ")}>
      <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="#e2e8f0" />
      <path d={segments.join(" ")} fill="none" stroke={ACCENT} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {points.map((p, i) =>
        p.value === null ? null : (
          <circle key={p.label} cx={x(i)} cy={y(p.value)} r="4" fill={ACCENT} stroke="#fff" strokeWidth="2">
            <title>{`${p.label}: ${format(p.value)}`}</title>
          </circle>
        )
      )}
    </svg>
  );
}

/** Every listing is a dot on the common price scale; the tick is the average (only when there is one). */
export function DotStrip({ values, avg, min, max, format }: { values: number[]; avg: number | null; min: number; max: number; format: (v: number) => string }) {
  const at = (v: number) => (max === min ? 50 : ((v - min) / (max - min)) * 100);
  return (
    <div className="relative mx-2 h-6" role="img" aria-label={values.map(format).join(", ")}>
      <div className="absolute inset-x-[-8px] top-1/2 h-px bg-slate-200" />
      {avg !== null && <div className="absolute top-0.5 h-5 w-0.5 -translate-x-1/2 bg-slate-900" style={{ left: `${at(avg)}%` }} />}
      {values.map((v, i) => (
        <span key={i} className="group absolute top-0 h-6 w-6 -translate-x-1/2" style={{ left: `${at(v)}%` }}>
          <Tip text={format(v)} />
          <span className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white" style={{ background: ACCENT }} />
        </span>
      ))}
    </div>
  );
}
