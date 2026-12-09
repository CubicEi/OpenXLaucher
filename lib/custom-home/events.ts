import type { XamlNode } from "@/lib/custom-home/types";

export interface CustomHomeEvent {
  type: string;
  data: string;
}

/** Collect EventType/EventData plus nested CustomEventService chains. */
export function collectXamlEvents(node: XamlNode): CustomHomeEvent[] {
  const events: CustomHomeEvent[] = [];
  const type = node.attrs.EventType ?? node.attrs.Type;
  const data = node.attrs.EventData ?? node.attrs.Data ?? "";
  // MyListItem uses Type="Clickable" for interactivity — not an event type.
  if (type && type.trim().toLowerCase() !== "clickable") {
    events.push({ type: type.trim(), data });
  }

  const walk = (children: XamlNode[]) => {
    for (const child of children) {
      const tag = child.tag.toLowerCase();
      if (tag === "customevent") {
        const t = child.attrs.Type ?? child.attrs.EventType;
        if (t) {
          events.push({
            type: t.trim(),
            data: child.attrs.Data ?? child.attrs.EventData ?? "",
          });
        }
        continue;
      }
      if (
        tag === "customeventservice.events" ||
        tag === "customeventcollection"
      ) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return events;
}

export function splitEventData(data: string): string[] {
  return data.split("|");
}

/** Parse `host`, `host:port`, or `host|port` style server strings. */
export function parseServerAddress(raw: string): { host: string; port?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // host:port (IPv6 in brackets not handled — rare in PCL EventData)
  const colon = trimmed.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(trimmed.slice(colon + 1))) {
    return { host: trimmed.slice(0, colon), port: trimmed.slice(colon + 1) };
  }
  return { host: trimmed };
}

/**
 * Build Minecraft client join args.
 * Prefer `--quickPlayMultiplayer` for 1.20+, else classic `--server` / `--port`.
 */
export function buildServerJoinGameArgs(
  serverRaw: string,
  minecraftVersion?: string,
): string[] {
  const parsed = parseServerAddress(serverRaw);
  if (!parsed) return [];
  const { host, port } = parsed;
  const ver = (minecraftVersion ?? "").trim();
  const useQuickPlay = (() => {
    const m = ver.match(/^(\d+)\.(\d+)/);
    if (!m) return false;
    const major = Number(m[1]);
    const minor = Number(m[2]);
    return major > 1 || (major === 1 && minor >= 20);
  })();

  if (useQuickPlay) {
    const target = port ? `${host}:${port}` : host;
    return ["--quickPlayMultiplayer", target];
  }
  const args = ["--server", host];
  if (port) {
    args.push("--port", port);
  }
  return args;
}

/** Map PCL PageType|PageSubType to OpenX routes (best-effort). */
export function mapPclPageToRoute(pageType: string, pageSubType?: string): string | null {
  const main = pageType.trim().toLowerCase();
  const sub = (pageSubType ?? "").trim().toLowerCase();

  switch (main) {
    case "launch":
    case "homepage":
    case "main":
      return "/";
    case "download":
      return "/download";
    case "setup":
    case "settings":
      if (sub.includes("ui") || sub.includes("appearance")) return "/settings";
      return "/settings";
    case "versionselect":
    case "versionsel":
    case "version":
      return "/select-version";
    case "profile":
    case "account":
    case "profiles":
      return "/profiles";
    case "instance":
    case "gamesettings":
    case "versionsetting":
      return "/game-settings";
    case "tools":
    case "other":
      return "/tools";
    case "multiplayer":
    case "link":
      return "/multiplayer";
    case "checkupdate":
    case "update":
      return "/check-update";
    default:
      return null;
  }
}

export const SUPPORTED_EVENT_TYPES = new Set([
  "打开网页",
  "弹出窗口",
  "弹出提示",
  "复制文本",
  "启动游戏",
  "打开文件",
  "下载文件",
  "刷新主页",
  "刷新页面",
  "切换页面",
  "打开帮助",
  "独立页面",
  "修改变量",
  "写入变量",
  "内存优化",
  "执行命令",
]);
