/**
 * Minecraft 历代启动日志就绪判定（与 `startup_detection.rs` 对齐）。
 *
 * | 时期 | 版本 | 就绪信号（原版） |
 * |------|------|------------------|
 * | α/β/inf | b1.8, inf-* | OpenAL initialized |
 * | 1.0–1.5 | 1.2.5 | OpenAL initialized / (Silent Mode) |
 * | 1.6–1.12 | | Sound engine started / Created textures-atlas |
 * | 1.13+ | | Sound engine started、Narrator、Backend LWJGL |
 * | 加载器 | Forge/Fabric… | Mod loading complete 等 |
 */

/** 启动完成（最后一阶段）— 用于进度条与 UI */
export const CLIENT_READY_LINE_PATTERNS: RegExp[] = [
  /Mods loaded/i,
  /successfully loaded \d+ mods/i,
  /Forge Mod Loader has successfully loaded/i,
  /(?:Early )?mod loading complete/i,
  /Sound engine started/i,
  /Narrator library/i,
  /Backend library:\s*LWJGL/i,
  /Minecraft initialized/i,
  /Minecraft client (?:has )?started/i,
  /OpenAL initialized/i,
  /Switching to No Sound|\(Silent Mode\)/i,
  /Created:\s*\d+x\d+\s+textures-atlas/i,
  /Client started/i,
  /Minecraft has started|Started Minecraft/i,
  /Display created|Created display/i,
];

export function lineIndicatesClientReady(message: string): boolean {
  const lower = message.toLowerCase();
  if (CLIENT_READY_LINE_PATTERNS.some((re) => re.test(message))) {
    return true;
  }
  if (lower.includes("textures-atlas") && lower.includes("created")) {
    return true;
  }
  return false;
}