"use client";

import { useMemo, useSyncExternalStore } from "react";
import { useI18n } from "@/components/i18n/use-i18n";
import { cn } from "@/lib/utils";

function startOfWeekOffset(language: string): number {
  // zh locales typically start the week on Monday.
  if (language.toLowerCase().startsWith("zh")) return 1;
  return 0;
}

function buildMonthCells(year: number, month: number, weekStartsOn: number) {
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const weekday = first.getDay();
  const leading = (weekday - weekStartsOn + 7) % 7;
  const cells: Array<{ day: number | null; key: string }> = [];

  for (let i = 0; i < leading; i += 1) {
    cells.push({ day: null, key: `pad-${i}` });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({ day, key: `d-${day}` });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ day: null, key: `trail-${cells.length}` });
  }
  return cells;
}

export function HomeMonthCalendar({ className }: { className?: string }) {
  const { language } = useI18n();
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const now = useMemo(() => {
    if (!mounted) return null;
    return new Date();
  }, [mounted]);

  const weekStartsOn = startOfWeekOffset(language);

  const weekdayLabels = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(language, { weekday: "narrow" });
    // 2024-01-07 is Sunday — walk forward from weekStartsOn.
    const baseSunday = new Date(2024, 0, 7);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(baseSunday);
      d.setDate(baseSunday.getDate() + ((weekStartsOn + i) % 7));
      return formatter.format(d);
    });
  }, [language, weekStartsOn]);

  const monthTitle = useMemo(() => {
    if (!now) return "\u00a0";
    return now.toLocaleDateString(language, { year: "numeric", month: "long" });
  }, [language, now]);

  const cells = useMemo(() => {
    if (!now) return [];
    return buildMonthCells(now.getFullYear(), now.getMonth(), weekStartsOn);
  }, [now, weekStartsOn]);

  const todayDay = now?.getDate() ?? -1;

  return (
    <div className={cn("rounded-xl border border-border/50 bg-background/30 p-2.5", className)}>
      <p className="mb-2 text-center text-xs font-medium text-muted-foreground">{monthTitle}</p>
      <div className="grid grid-cols-7 gap-y-0.5 text-center">
        {weekdayLabels.map((label, i) => (
          <span
            key={`w-${i}`}
            className="py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/80"
          >
            {label}
          </span>
        ))}
        {cells.map((cell) => {
          const isToday = cell.day === todayDay;
          return (
            <span
              key={cell.key}
              className={cn(
                "mx-auto flex size-7 items-center justify-center rounded-full text-[11px] tabular-nums",
                cell.day == null && "invisible",
                isToday
                  ? "bg-primary font-semibold text-primary-foreground"
                  : "text-foreground/85",
              )}
            >
              {cell.day ?? ""}
            </span>
          );
        })}
      </div>
    </div>
  );
}
