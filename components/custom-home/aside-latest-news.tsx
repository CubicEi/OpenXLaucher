"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Loader2, Newspaper } from "lucide-react";
import { useI18n } from "@/components/i18n/use-i18n";
import { minecraftNewsFetch, openExternalUrl } from "@/lib/custom-home/api";
import type { MinecraftNewsEntry } from "@/lib/custom-home/types";
import { cn } from "@/lib/utils";

export function AsideLatestNews({
  className,
  refreshToken = 0,
}: {
  className?: string;
  refreshToken?: number;
}) {
  const { t, language } = useI18n();
  const [loading, setLoading] = useState(true);
  const [entry, setEntry] = useState<MinecraftNewsEntry | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await minecraftNewsFetch(1);
      setEntry(list[0] ?? null);
    } catch {
      setEntry(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load, refreshToken]);

  const openLink = async () => {
    if (!entry?.readMoreLink) return;
    try {
      await openExternalUrl(entry.readMoreLink);
    } catch {
      /* ignore */
    }
  };

  const dateLabel = entry?.date
    ? new Date(entry.date).toLocaleDateString(language, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : null;

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-2", className)}>
      <p className="shrink-0 text-xs font-medium text-muted-foreground">
        {t("home.customHome.latestNews")}
      </p>

      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-border/40 bg-background/20 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {t("home.customHome.newsLoading")}
        </div>
      ) : !entry ? (
        <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border/40 bg-background/10 px-3 text-center text-xs text-muted-foreground">
          {t("home.customHome.newsEmpty")}
        </div>
      ) : (
        <button
          type="button"
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/50 bg-background/30 text-left transition-colors hover:border-border hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => void openLink()}
        >
          {entry.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={entry.image}
              alt=""
              className="h-24 w-full shrink-0 object-cover bg-muted"
            />
          ) : (
            <div className="flex h-20 w-full shrink-0 items-center justify-center bg-muted/60 text-muted-foreground">
              <Newspaper className="size-6" />
            </div>
          )}
          <span className="flex min-h-0 flex-1 flex-col gap-1 p-2.5">
            <span className="line-clamp-2 text-sm font-medium leading-snug">
              {entry.title}
            </span>
            {dateLabel ? (
              <span className="text-[11px] text-muted-foreground">
                {dateLabel}
                {entry.category ? ` · ${entry.category}` : ""}
              </span>
            ) : null}
            {entry.text ? (
              <span className="line-clamp-3 text-xs text-muted-foreground">
                {entry.text}
              </span>
            ) : null}
            <span className="mt-auto flex items-center gap-1 pt-1 text-[11px] text-primary">
              {t("home.customHome.readMore")}
              <ExternalLink className="size-3 opacity-70" />
            </span>
          </span>
        </button>
      )}
    </div>
  );
}
