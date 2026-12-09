import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/tauri-runtime";
import type {
  CustomHomeLoadResult,
  CustomHomeRemoteResult,
  MinecraftNewsEntry,
} from "@/lib/custom-home/types";

function asString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["xaml", "content", "body", "text", "data"]) {
      if (typeof record[key] === "string") return record[key] as string;
    }
  }
  return null;
}

function normalizeLoadResult(raw: unknown): CustomHomeLoadResult {
  if (typeof raw === "string") {
    return { xaml: raw };
  }
  if (raw && typeof raw === "object") {
    const record = raw as Partial<CustomHomeRemoteResult> & Record<string, unknown>;
    const xaml = asString(raw);
    if (xaml != null) {
      return {
        xaml,
        fromCache: Boolean(record.fromCache ?? record.from_cache ?? record.cached),
        version:
          typeof record.version === "string"
            ? record.version
            : record.version == null
              ? null
              : String(record.version),
      };
    }
  }
  throw new Error("Unexpected custom home payload");
}

function normalizeNews(raw: unknown): MinecraftNewsEntry[] {
  if (!Array.isArray(raw)) {
    throw new Error("Unexpected minecraft news payload");
  }
  return raw.map((item) => {
    const record = (item ?? {}) as Record<string, unknown>;
    const readMoreLink =
      (typeof record.readMoreLink === "string" && record.readMoreLink) ||
      (typeof record.read_more_link === "string" && record.read_more_link) ||
      "";
    return {
      title: typeof record.title === "string" ? record.title : "",
      text: typeof record.text === "string" ? record.text : "",
      image:
        typeof record.image === "string"
          ? record.image
          : null,
      readMoreLink,
      date: typeof record.date === "string" ? record.date : null,
      category: typeof record.category === "string" ? record.category : null,
    };
  });
}

/** Absolute default path: `<portable>/Custom.xaml`. */
export async function customHomeDefaultLocalPath(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string>("custom_home_default_local_path");
  } catch {
    return null;
  }
}

/** Read local Custom.xaml text (absolute path required by backend). */
export async function customHomeReadLocal(path: string): Promise<CustomHomeLoadResult> {
  if (!isTauriRuntime()) {
    throw new Error("Custom homepage requires the desktop launcher");
  }
  const raw = await invoke<unknown>("custom_home_read_local", { path });
  return normalizeLoadResult(raw);
}

/**
 * Fetch remote Custom.xaml via PCL protocol (UA/Referer + version cache).
 * Backend arg: `force_refresh`; also try camelCase for IPC variants.
 */
export async function customHomeFetchRemote(
  url: string,
  forceRefresh = false,
): Promise<CustomHomeLoadResult> {
  if (!isTauriRuntime()) {
    throw new Error("Custom homepage requires the desktop launcher");
  }
  try {
    // Rust param is `force_refresh`; some IPC layers expose camelCase.
    const raw = await invoke<unknown>("custom_home_fetch_remote", {
      url,
      force_refresh: forceRefresh,
    });
    return normalizeLoadResult(raw);
  } catch (firstError) {
    try {
      const raw = await invoke<unknown>("custom_home_fetch_remote", {
        url,
        forceRefresh,
      });
      return normalizeLoadResult(raw);
    } catch {
      throw firstError;
    }
  }
}

/** Fetch Mojang launcher news (trimmed entries from backend). */
export async function minecraftNewsFetch(limit = 20): Promise<MinecraftNewsEntry[]> {
  if (!isTauriRuntime()) {
    throw new Error("Minecraft news requires the desktop launcher");
  }
  const raw = await invoke<unknown>("minecraft_news_fetch", { limit });
  return normalizeNews(raw);
}

export type CustomHomeHelpResult = {
  title: string;
  xaml: string;
  /** Remote XAML URL or local absolute path (for relative images). */
  source?: string | null;
};

/** Load a PCL help / independent page (JSON meta + sibling XAML). */
export async function customHomeFetchHelp(
  pathOrUrl: string,
): Promise<CustomHomeHelpResult> {
  if (!isTauriRuntime()) {
    throw new Error("Help pages require the desktop launcher");
  }
  const raw = await invoke<CustomHomeHelpResult>("custom_home_fetch_help", {
    pathOrUrl,
    path_or_url: pathOrUrl,
  });
  return {
    title: raw?.title ?? "",
    xaml: raw?.xaml ?? "",
    source: raw?.source ?? null,
  };
}

/** Open URL / path with system handler. */
export async function openExternalUrl(url: string): Promise<void> {
  if (!url.trim()) return;
  if (isTauriRuntime()) {
    await invoke("open_external", { url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export type HomepageVariable = {
  name: string;
  value: string;
  updatedAt?: number;
};

/** Read one persisted homepage variable (`HomepageValue.db`). */
export async function homepageValueGet(name: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>("homepage_value_get", { name });
  } catch {
    return null;
  }
}

/** Read all persisted homepage variables as a name→value map. */
export async function homepageValueGetAll(): Promise<Record<string, string>> {
  if (!isTauriRuntime()) return {};
  try {
    const rows = await invoke<HomepageVariable[]>("homepage_value_get_all");
    const map: Record<string, string> = {};
    for (const row of rows ?? []) {
      if (row?.name) map[row.name] = row.value ?? "";
    }
    return map;
  } catch {
    return {};
  }
}

/** Persist a homepage variable. */
export async function homepageValueSet(name: string, value: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("Homepage variables require the desktop launcher");
  }
  await invoke("homepage_value_set", { name, value });
}

/** Delete a homepage variable. */
export async function homepageValueDelete(name: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>("homepage_value_delete", { name });
  } catch {
    return false;
  }
}
