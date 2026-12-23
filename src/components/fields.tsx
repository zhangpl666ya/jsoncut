import { useState, type ReactNode } from 'react';

const inputCls =
  'w-full h-7 px-2 rounded-md border border-gray-200 text-xs font-mono-num text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none transition-colors';

const round = (v: number, digits: number) => Number(v.toFixed(digits));

/** 数字框：敲到一半（空、负号、小数点）不会被改回去，离开时再规整 */
export function NumField({
  value,
  onChange,
  onDone,
  label,
  min = -Infinity,
  max = Infinity,
  step = 1,
  digits = 0,
  prefix,
  suffix,
  className = '',
}: {
  value: number;
  onChange: (v: number) => void;
  onDone?: () => void;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  digits?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span className={`relative block ${className}`}>
      {prefix && (
        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-gray-400 pointer-events-none">{prefix}</span>
      )}
      <input
        type="number"
        aria-label={label}
        value={draft ?? String(round(value, digits))}
        min={Number.isFinite(min) ? min : undefined}
        max={Number.isFinite(max) ? max : undefined}
        step={step}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value.trim() === '' || !Number.isFinite(v)) return;
          onChange(Math.max(min, Math.min(max, v)));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
        }}
        onBlur={() => {
          setDraft(null);
          onDone?.();
        }}
        className={`${inputCls} ${prefix ? 'pl-6' : ''} ${suffix ? 'pr-5' : ''} [&::-webkit-inner-spin-button]:hidden`}
      />
      {suffix && (
        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-gray-400 pointer-events-none">{suffix}</span>
      )}
    </span>
  );
}

/** 一行参数：左边名字，右边控件 */
export function Row({ label, children, extra }: { label: string; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 min-h-7">
      <span className="w-14 shrink-0 text-xs text-gray-600">{label}</span>
      <div className="flex-1 min-w-0 flex items-center gap-2">{children}</div>
      {extra}
    </div>
  );
}

export function Slider({
  value,
  onChange,
  onStart,
  onDone,
  label,
  min,
  max,
  step,
  center,
}: {
  value: number;
  onChange: (v: number) => void;
  onStart?: () => void;
  onDone?: () => void;
  label: string;
  min: number;
  max: number;
  step: number;
  /** 靠近这个值时吸附，方便拖回默认 */
  center?: number;
}) {
  return (
    <input
      type="range"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={Math.max(min, Math.min(max, value))}
      onPointerDown={onStart}
      onChange={(e) => {
        const v = Number(e.target.value);
        onChange(center !== undefined && Math.abs(v - center) < (max - min) * 0.015 ? center : v);
      }}
      onBlur={onDone}
      className="flex-1 min-w-0 accent-gray-900 h-1.5 cursor-pointer"
    />
  );
}

export function Pills<T extends string | number>({
  value,
  items,
  onChange,
  label,
}: {
  value: T | undefined;
  items: ReadonlyArray<{ value: T; label: ReactNode; title?: string }>;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-1 min-w-0 rounded-md bg-gray-100 p-0.5">
      {items.map((it) => (
        <button
          key={it.value}
          type="button"
          title={it.title}
          aria-pressed={value === it.value}
          onClick={() => onChange(it.value)}
          className={`flex-1 min-w-0 h-6 px-1 rounded text-xs whitespace-nowrap inline-flex items-center justify-center transition-colors cursor-pointer ${
            value === it.value ? 'bg-white text-gray-900 font-medium shadow-2xs' : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function ColorField({
  value,
  onChange,
  onDone,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  onDone?: () => void;
  label: string;
}) {
  return (
    <input
      type="color"
      aria-label={label}
      title={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onDone}
      className="w-7 h-7 shrink-0 rounded-md border border-gray-200 cursor-pointer bg-white"
    />
  );
}

export function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2 pt-3.5 first:pt-0 border-t border-gray-100 first:border-t-0">
      <div className="flex items-center justify-between gap-2 min-h-5">
        <h3 className="text-xs font-semibold text-gray-900">{title}</h3>
        {extra}
      </div>
      {children}
    </section>
  );
}
