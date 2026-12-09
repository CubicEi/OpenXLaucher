/**
 * Resolve Custom.xaml image Sources: http(s), local paths, pack:// CDN map, FallbackSource.
 * Does NOT reuse schematic atlas.png.
 */

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/tauri-runtime";

/** mcasset CDN for vanilla-like block textures (1.20.4). */
const MCASSET_BLOCK =
  "https://assets.mcasset.cloudflare.com/1.20.4/assets/minecraft/textures/block";
const MCASSET_ITEM =
  "https://assets.mcasset.cloudflare.com/1.20.4/assets/minecraft/textures/item";

/** PCL built-in pack:// image → public CDN URL (case-insensitive basename). */
const PACK_CDN_BY_BASENAME: Record<string, string> = {
  "commandblock.png": `${MCASSET_BLOCK}/command_block_front.png`,
  "cobblestone.png": `${MCASSET_BLOCK}/cobblestone.png`,
  "goldblock.png": `${MCASSET_BLOCK}/gold_block.png`,
  "grass.png": `${MCASSET_BLOCK}/grass_block_side.png`,
  "grasspath.png": `${MCASSET_BLOCK}/dirt_path_top.png`,
  "anvil.png": `${MCASSET_BLOCK}/anvil.png`,
  "redstoneblock.png": `${MCASSET_BLOCK}/redstone_block.png`,
  "redstonelampon.png": `${MCASSET_BLOCK}/redstone_lamp_on.png`,
  "redstonelampoff.png": `${MCASSET_BLOCK}/redstone_lamp.png`,
  "egg.png": `${MCASSET_ITEM}/egg.png`,
  // Loader icons: simple branded placeholders (not in vanilla atlas).
  "fabric.png":
    "https://raw.githubusercontent.com/FabricMC/fabricmc.net/master/src/assets/logo.png",
  "neoforge.png":
    "https://raw.githubusercontent.com/neoforged/.github/main/assets/logo.png",
  "noicon.png":
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#9ca3af" opacity=".35" rx="4"/></svg>`,
    ),
};

function guessMime(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    case "bmp":
      return "image/bmp";
    default:
      return "application/octet-stream";
  }
}

function isHttpUrl(src: string): boolean {
  return /^https?:\/\//i.test(src);
}

function isPackUri(src: string): boolean {
  return /^pack:\/\//i.test(src);
}

function isLikelyAbsolutePath(src: string): boolean {
  if (/^[a-zA-Z]:[\\/]/.test(src)) return true;
  if (src.startsWith("\\\\")) return true;
  if (src.startsWith("/") && !src.startsWith("//")) return true;
  return false;
}

/** Normalize pack://application:,,,/images/Blocks/Foo.png → basename. */
export function packUriBasename(src: string): string | null {
  const trimmed = src.trim();
  if (!isPackUri(trimmed)) return null;
  const withoutScheme = trimmed.replace(/^pack:\/\/[^/]*\/+/i, "");
  const path = withoutScheme.replace(/^,+/, "");
  const parts = path.split(/[/\\]/).filter(Boolean);
  const base = parts[parts.length - 1];
  return base || null;
}

export function resolvePackCdnUrl(src: string): string | null {
  const base = packUriBasename(src);
  if (!base) return null;
  const mapped = PACK_CDN_BY_BASENAME[base.toLowerCase()];
  if (mapped) return mapped;
  // Best-effort: treat as block texture name (PascalCase → snake_case).
  const stem = base.replace(/\.png$/i, "");
  const snake = stem
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/\s+/g, "_")
    .toLowerCase();
  return `${MCASSET_BLOCK}/${snake}.png`;
}

function joinPath(baseDir: string, relative: string): string {
  const base = baseDir.replace(/[/\\]+$/, "");
  const rel = relative.replace(/^[/\\]+/, "");
  const sep = base.includes("\\") ? "\\" : "/";
  return `${base}${sep}${rel}`;
}

async function localPathToUrl(absPath: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const url = convertFileSrc(absPath);
    if (url) return url;
  } catch {
    /* fall through to base64 */
  }
  try {
    const b64 = await invoke<string>("read_file_base64", { path: absPath });
    if (!b64) return null;
    return `data:${guessMime(absPath)};base64,${b64}`;
  } catch {
    return null;
  }
}

export type ResolvedImageSource = {
  /** Primary display URL (may still fail at <img> load time). */
  primary: string | null;
  /** Fallback when primary errors (http / pack / resolved local). */
  fallback: string | null;
  /** Optional loading placeholder (resolved eagerly when local/pack). */
  loading: string | null;
};

/**
 * Resolve Source / FallbackSource / LoadingSource to usable URLs.
 * `baseDir` is the directory of the Custom.xaml file (for relative paths).
 */
export async function resolveXamlImageSources(opts: {
  source?: string;
  fallbackSource?: string;
  loadingSource?: string;
  baseDir?: string;
}): Promise<ResolvedImageSource> {
  const resolveOne = async (raw: string | undefined): Promise<string | null> => {
    const src = (raw ?? "").trim();
    if (!src) return null;
    if (isHttpUrl(src)) return src;
    if (isPackUri(src)) return resolvePackCdnUrl(src);
    if (isLikelyAbsolutePath(src)) return localPathToUrl(src);
    if (opts.baseDir?.trim()) {
      return localPathToUrl(joinPath(opts.baseDir.trim(), src));
    }
    // Relative without base: try as-is via convertFileSrc (may fail).
    return localPathToUrl(src);
  };

  const [primary, fallback, loading] = await Promise.all([
    resolveOne(opts.source),
    resolveOne(opts.fallbackSource),
    resolveOne(opts.loadingSource),
  ]);

  return { primary, fallback, loading };
}
