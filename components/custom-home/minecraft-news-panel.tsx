"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Loader2, Newspaper, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/components/i18n/use-i18n";
import { minecraftNewsFetch, openExternalUrl } from "@/lib/custom-home/api";
import type { MinecraftNewsEntry } from "@/lib/custom-home/types";
import { cn } from "@/lib/utils";

export function MinecraftNewsPanel({
  className,
  refreshToken = 0,
}: {
  className?: string;
  refreshToken?: number;
}) {
  const { t, language } = useI18n();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<MinecraftNewsEntry[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await minecraftNewsFetch(20);
      setEntries(list);
    } catch (e) {
      setEntries([]);
      setError(e instanceof Error ? e.message : String(e));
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

  const openLink = async (url?: string) => {
    if (!url) return;
    try {
      await openExternalUrl(url);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Newspaper className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">{t("home.customHome.newsTitle")}</h2>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          {t("home.customHome.refresh")}
        </Button>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t("home.customHome.newsLoading")}
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <p className="max-w-sm text-sm text-destructive">{t("home.customHome.newsError")}</p>
          <p className="max-w-sm text-xs text-muted-foreground">{error}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
            {t("home.customHome.retry")}
          </Button>
        </div>
      ) : entries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          {t("home.customHome.newsEmpty")}
        </div>
      ) : (
        <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          {entries.map((entry) => {
            const dateLabel = entry.date
              ? new Date(entry.date).toLocaleDateString(language, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })
              : null;
            return (
              <li key={`${entry.title}-${entry.date ?? ""}-${entry.readMoreLink}`}>
                <button
                  type="button"
                  className="flex w-full gap-3 rounded-xl border border-transparent p-2.5 text-left transition-colors hover:border-border hover:bg-muted/50"
                  onClick={() => void openLink(entry.readMoreLink)}
                >
                  {entry.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={entry.image}
                      alt=""
                      className="h-16 w-24 shrink-0 rounded-lg object-cover bg-muted"
                    />
                  ) : (
                    <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <Newspaper className="size-5" />
                    </div>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-sm font-medium">{entry.title}</span>
                    {dateLabel ? (
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {dateLabel}
                        {entry.category ? ` · ${entry.category}` : ""}
                      </span>
                    ) : null}
                    {entry.text ? (
                      <span className="mt-1 line-clamp-2 block text-xs text-muted-foreground">
                        {entry.text}
                      </span>
                    ) : null}
                  </span>
                  <ExternalLink className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
