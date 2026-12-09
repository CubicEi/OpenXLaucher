"use client";

import { useCallback, useEffect, useState } from "react";
import {
  customHomeFetchRemote,
  customHomeReadLocal,
  homepageValueGetAll,
} from "@/lib/custom-home/api";
import {
  replaceCustomHomeTags,
  type ReplaceTagContext,
} from "@/lib/custom-home/replace-tags";
import type { CustomHomeSettings } from "@/components/settings/settings-provider";

export type CustomHomeContentState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; xaml: string; fromCache?: boolean }
  | { status: "error"; message: string };

async function fetchCustomHomeContent(
  customHome: CustomHomeSettings,
  replaceCtx: ReplaceTagContext,
  forceRefresh: boolean,
): Promise<Exclude<CustomHomeContentState, { status: "loading" }>> {
  if (customHome.source === "none") {
    return { status: "idle" };
  }

  try {
    let raw: string;
    let fromCache: boolean | undefined;
    if (customHome.source === "local") {
      const path = customHome.localPath.trim();
      if (!path) {
        throw new Error("Local Custom.xaml path is empty");
      }
      const result = await customHomeReadLocal(path);
      raw = result.xaml;
      fromCache = result.fromCache;
    } else {
      const url = customHome.remoteUrl.trim();
      if (!url) {
        throw new Error("Remote homepage URL is empty");
      }
      const result = await customHomeFetchRemote(url, forceRefresh);
      raw = result.xaml;
      fromCache = result.fromCache;
    }

    const variables = await homepageValueGetAll();
    return {
      status: "ready",
      xaml: replaceCustomHomeTags(raw, { ...replaceCtx, variables }),
      fromCache,
    };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export function useCustomHomeContent(
  customHome: CustomHomeSettings,
  replaceCtx: ReplaceTagContext,
  refreshToken = 0,
) {
  const [state, setState] = useState<CustomHomeContentState>({ status: "idle" });

  const load = useCallback(
    async (forceRefresh = false) => {
      if (customHome.source === "none") {
        setState({ status: "idle" });
        return;
      }

      setState({ status: "loading" });
      const next = await fetchCustomHomeContent(customHome, replaceCtx, forceRefresh);
      setState(next);
    },
    [customHome, replaceCtx],
  );

  useEffect(() => {
    let cancelled = false;
    const forceRefresh = refreshToken > 0;

    void Promise.resolve().then(async () => {
      if (cancelled) return;

      if (customHome.source === "none") {
        setState({ status: "idle" });
        return;
      }

      setState({ status: "loading" });
      const next = await fetchCustomHomeContent(customHome, replaceCtx, forceRefresh);
      if (cancelled) return;
      setState(next);
    });

    return () => {
      cancelled = true;
    };
  }, [customHome, refreshToken, replaceCtx]);

  return { state, reload: load };
}

/** Parent directory of a local Custom.xaml path (for relative images). */
export function customHomeImageBaseDir(localPath: string | undefined): string | undefined {
  const path = (localPath ?? "").trim();
  if (!path) return undefined;
  const normalized = path.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx <= 0) return undefined;
  // Preserve original separators when possible.
  return path.slice(0, path.length - (normalized.length - idx));
}
