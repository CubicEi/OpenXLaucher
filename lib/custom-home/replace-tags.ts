export interface ReplaceTagContext {
  user?: string;
  name?: string;
  path?: string;
  minecraft?: string;
  now?: Date;
  /** Persisted homepage variables (`{variable:name}`). */
  variables?: Record<string, string>;
  /** Mimicked PCL version string for `{pcl_version}`. */
  pclVersion?: string;
  /** Optional `{setup:…}` mappings into OpenX settings. */
  setup?: Record<string, string>;
}

/** Matches backend `PCL_VERSION_STANDARD` for community filter compatibility. */
export const DEFAULT_PCL_VERSION = "2.10.9";

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatTime(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Apply common PCL homepage replace markers before XML parse.
 * Does not refresh every second; call again on explicit homepage refresh.
 */
export function replaceCustomHomeTags(source: string, ctx: ReplaceTagContext = {}): string {
  const now = ctx.now ?? new Date();
  const variables = ctx.variables ?? {};
  const setup = ctx.setup ?? {};
  const pclVersion = ctx.pclVersion ?? DEFAULT_PCL_VERSION;

  const map: Record<string, string> = {
    "{date}": formatDate(now),
    "{time}": formatTime(now),
    "{user}": ctx.user ?? "",
    "{name}": ctx.name ?? ctx.user ?? "",
    "{path}": ctx.path ?? "",
    "{minecraft}": ctx.minecraft ?? "",
    "{pcl_version}": pclVersion,
  };

  let result = source;
  for (const [token, value] of Object.entries(map)) {
    if (result.includes(token)) {
      result = result.split(token).join(value);
    }
  }

  // {variable:name} and {variable:name:default}
  result = result.replace(
    /\{variable:([^}:]+)(?::([^}]*))?\}/g,
    (_full, name: string, fallback?: string) => {
      const key = String(name ?? "").trim();
      if (!key) return fallback ?? "";
      if (Object.prototype.hasOwnProperty.call(variables, key)) {
        return variables[key] ?? "";
      }
      return fallback ?? "";
    },
  );

  // {setup:key} — mapped subset only; unknown → empty
  result = result.replace(/\{setup:([^}]+)\}/g, (_full, key: string) => {
    const k = String(key ?? "").trim();
    if (!k) return "";
    if (Object.prototype.hasOwnProperty.call(setup, k)) {
      return setup[k] ?? "";
    }
    return "";
  });

  return result;
}
