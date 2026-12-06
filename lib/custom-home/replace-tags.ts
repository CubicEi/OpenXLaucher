export interface ReplaceTagContext {
  user?: string;
  name?: string;
  path?: string;
  minecraft?: string;
  now?: Date;
}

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
  const map: Record<string, string> = {
    "{date}": formatDate(now),
    "{time}": formatTime(now),
    "{user}": ctx.user ?? "",
    "{name}": ctx.name ?? ctx.user ?? "",
    "{path}": ctx.path ?? "",
    "{minecraft}": ctx.minecraft ?? "",
  };

  let result = source;
  for (const [token, value] of Object.entries(map)) {
    if (result.includes(token)) {
      result = result.split(token).join(value);
    }
  }
  return result;
}
