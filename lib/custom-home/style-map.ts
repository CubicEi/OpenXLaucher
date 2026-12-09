import type { CSSProperties } from "react";
import type { XamlAttrMap } from "@/lib/custom-home/types";

function parseLength(raw: string | undefined): string | undefined {
  if (raw == null || raw === "" || /^auto$/i.test(raw)) return undefined;
  const trimmed = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return `${trimmed}px`;
  if (/^-?\d+(\.\d+)?(px|em|rem|%)$/i.test(trimmed)) return trimmed;
  return undefined;
}

/** WPF Thickness: `L,T,R,B` | `H,V` | `all` */
export function thicknessToCss(raw: string | undefined): string | undefined {
  if (raw == null || raw === "") return undefined;
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 1) {
    const v = parseLength(parts[0]);
    return v;
  }
  if (parts.length === 2) {
    const h = parseLength(parts[0]) ?? "0";
    const v = parseLength(parts[1]) ?? "0";
    return `${v} ${h}`;
  }
  if (parts.length >= 4) {
    const left = parseLength(parts[0]) ?? "0";
    const top = parseLength(parts[1]) ?? "0";
    const right = parseLength(parts[2]) ?? "0";
    const bottom = parseLength(parts[3]) ?? "0";
    return `${top} ${right} ${bottom} ${left}`;
  }
  return undefined;
}

function mapAlignment(
  horizontal?: string,
  vertical?: string,
): Pick<CSSProperties, "alignSelf" | "justifySelf" | "textAlign"> {
  const style: Pick<CSSProperties, "alignSelf" | "justifySelf" | "textAlign"> = {};
  switch ((horizontal ?? "").toLowerCase()) {
    case "left":
      style.alignSelf = "flex-start";
      style.justifySelf = "start";
      style.textAlign = "left";
      break;
    case "right":
      style.alignSelf = "flex-end";
      style.justifySelf = "end";
      style.textAlign = "right";
      break;
    case "center":
      style.alignSelf = "center";
      style.justifySelf = "center";
      style.textAlign = "center";
      break;
    case "stretch":
      style.alignSelf = "stretch";
      style.justifySelf = "stretch";
      break;
    default:
      break;
  }
  switch ((vertical ?? "").toLowerCase()) {
    case "top":
      style.alignSelf = style.alignSelf ?? "flex-start";
      break;
    case "bottom":
      style.alignSelf = "flex-end";
      break;
    case "center":
      style.alignSelf = "center";
      break;
    case "stretch":
      style.alignSelf = "stretch";
      break;
    default:
      break;
  }
  return style;
}

/**
 * CSS Grid cell placement for WPF HorizontalAlignment / VerticalAlignment.
 * Unlike flex `mapAlignment`, horizontal → justify-self, vertical → align-self only.
 */
export function gridCellAlignmentStyle(attrs: XamlAttrMap): CSSProperties {
  const style: CSSProperties = {};
  switch ((attrs.HorizontalAlignment ?? "").toLowerCase()) {
    case "left":
      style.justifySelf = "start";
      break;
    case "right":
      style.justifySelf = "end";
      break;
    case "center":
      style.justifySelf = "center";
      break;
    case "stretch":
      style.justifySelf = "stretch";
      break;
    default:
      break;
  }
  switch ((attrs.VerticalAlignment ?? "").toLowerCase()) {
    case "top":
      style.alignSelf = "start";
      break;
    case "bottom":
      style.alignSelf = "end";
      break;
    case "center":
      style.alignSelf = "center";
      break;
    case "stretch":
      style.alignSelf = "stretch";
      break;
    default:
      break;
  }
  return style;
}

/**
 * Convert WPF/PCL hex colors to CSS.
 * WPF uses `#AARRGGBB` (or `#RGB` / `#RRGGBB`); CSS 8-digit hex is `#RRGGBBAA`.
 * Passing WPF `#FF000000` (opaque black) through unchanged makes CSS treat it as
 * transparent red (`#RRGGBBAA`), which hides TextBlock text on colored Borders.
 */
export function mapWpfColorHex(raw: string): string | undefined {
  const hex = raw.trim();
  if (!hex.startsWith("#")) return undefined;

  const body = hex.slice(1);
  if (!/^[0-9a-fA-F]+$/.test(body)) return undefined;

  if (body.length === 3 || body.length === 4) {
    // #RGB / #ARGB → expand
    if (body.length === 3) {
      const [r, g, b] = body.split("");
      return `#${r}${r}${g}${g}${b}${b}`;
    }
    const [a, r, g, b] = body.split("");
    const rr = `${r}${r}`;
    const gg = `${g}${g}`;
    const bb = `${b}${b}`;
    const aa = `${a}${a}`;
    if (aa.toLowerCase() === "ff") return `#${rr}${gg}${bb}`;
    if (aa.toLowerCase() === "00") return "transparent";
    const alpha = Number.parseInt(aa, 16) / 255;
    return `rgba(${Number.parseInt(rr, 16)}, ${Number.parseInt(gg, 16)}, ${Number.parseInt(bb, 16)}, ${Number(alpha.toFixed(3))})`;
  }

  if (body.length === 6) {
    return `#${body}`;
  }

  if (body.length === 8) {
    // WPF #AARRGGBB
    const aa = body.slice(0, 2);
    const rr = body.slice(2, 4);
    const gg = body.slice(4, 6);
    const bb = body.slice(6, 8);
    if (aa.toLowerCase() === "00") return "transparent";
    // Opaque near-black → theme foreground (PCL light-theme absolute blacks)
    if (
      aa.toLowerCase() === "ff" &&
      Number.parseInt(rr, 16) < 24 &&
      Number.parseInt(gg, 16) < 24 &&
      Number.parseInt(bb, 16) < 24
    ) {
      return "var(--foreground)";
    }
    if (aa.toLowerCase() === "ff") return `#${rr}${gg}${bb}`;
    const alpha = Number.parseInt(aa, 16) / 255;
    return `rgba(${Number.parseInt(rr, 16)}, ${Number.parseInt(gg, 16)}, ${Number.parseInt(bb, 16)}, ${Number(alpha.toFixed(3))})`;
  }

  return hex;
}

/** Map PCL/WPF `{DynamicResource ColorBrushN}` to OpenX theme CSS variables. */
export function mapDynamicBrush(raw: string): string | undefined {
  const match = raw.match(/\{DynamicResource\s+ColorBrush(\d+)\}/i);
  if (!match) return undefined;
  const n = Number(match[1]);
  switch (n) {
    case 1:
      return "var(--foreground)";
    case 2:
      return "var(--muted-foreground)";
    case 3:
      return "var(--primary)";
    case 4:
      return "var(--accent-foreground, var(--primary))";
    case 5:
      // PCL uses ColorBrush5 for soft hint/panel fills (not error red).
      return "color-mix(in oklab, var(--primary) 28%, var(--card))";
    case 6:
      return "var(--border)";
    case 7:
      return "var(--card-foreground, var(--foreground))";
    case 8:
      return "var(--secondary-foreground, var(--muted-foreground))";
    default:
      return "var(--foreground)";
  }
}

export function mapForeground(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const brush = mapDynamicBrush(raw);
  if (brush) return brush;
  const hex = mapWpfColorHex(raw);
  if (hex) return hex;
  if (raw.startsWith("rgb") || raw.startsWith("hsl")) return raw;
  return raw;
}

export function xamlAttrsToStyle(attrs: XamlAttrMap): CSSProperties {
  const style: CSSProperties = {
    ...mapAlignment(attrs.HorizontalAlignment, attrs.VerticalAlignment),
  };

  const width = parseLength(attrs.Width);
  const height = parseLength(attrs.Height);
  const maxHeight = parseLength(attrs.MaxHeight);
  const maxWidth = parseLength(attrs.MaxWidth);
  const margin = thicknessToCss(attrs.Margin);
  const padding = thicknessToCss(attrs.Padding);
  const color = mapForeground(attrs.Foreground ?? attrs.Color);
  const fontSize = parseLength(attrs.FontSize);
  const fontWeight = attrs.FontWeight;
  const textIndent = parseLength(attrs.TextIndent);

  if (width) style.width = width;
  if (height) style.height = height;
  if (maxHeight) {
    style.maxHeight = maxHeight;
    style.overflow = style.overflow ?? "hidden";
  }
  if (maxWidth) style.maxWidth = maxWidth;
  if (margin) style.margin = margin;
  if (padding) style.padding = padding;
  if (textIndent) style.textIndent = textIndent;
  if (color) style.color = color;
  if (fontSize) style.fontSize = fontSize;
  if (fontWeight) {
    const w = fontWeight.toLowerCase();
    if (w === "bold" || w === "semibold" || w === "medium") {
      style.fontWeight = w === "bold" ? 700 : w === "semibold" ? 600 : 500;
    } else if (/^\d+$/.test(fontWeight)) {
      style.fontWeight = Number(fontWeight);
    }
  }

  if (/^wrap$/i.test(attrs.TextWrapping ?? "")) {
    style.whiteSpace = "normal";
    style.overflowWrap = "anywhere";
  }

  const opacity = attrs.Opacity;
  if (opacity && !Number.isNaN(Number(opacity))) {
    style.opacity = Number(opacity);
  }

  return style;
}

function parseGridTrack(part: string): string {
  if (part === "*" || part.toLowerCase() === "1*") return "1fr";
  if (part.endsWith("*")) {
    const n = part.slice(0, -1);
    return `${n || 1}fr`;
  }
  if (/^auto$/i.test(part)) return "auto";
  return parseLength(part) ?? "auto";
}

export function parseGridColumns(definitions: string | undefined): string {
  if (!definitions?.trim()) return "1fr";
  return definitions
    .split(/[, ]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parseGridTrack)
    .join(" ");
}

export function parseGridRows(definitions: string | undefined): string | undefined {
  if (!definitions?.trim()) return undefined;
  return definitions
    .split(/[, ]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parseGridTrack)
    .join(" ");
}

/** Read Grid.ColumnSpan / Grid.RowSpan (1-based WPF indices already handled by callers). */
export function gridSpan(attrs: XamlAttrMap, kind: "column" | "row"): number | undefined {
  const raw =
    kind === "column"
      ? attrs["Grid.ColumnSpan"] ?? attrs.ColumnSpan
      : attrs["Grid.RowSpan"] ?? attrs.RowSpan;
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 1 ? n : undefined;
}

export function borderAttrsToStyle(attrs: XamlAttrMap): CSSProperties {
  const style: CSSProperties = { ...xamlAttrsToStyle(attrs) };
  const thickness = thicknessToCss(attrs.BorderThickness ?? attrs.BorderWidth);
  if (thickness) {
    // WPF thickness can be 4-value; CSS borderWidth prefers uniform for simplicity.
    const first = thickness.split(/\s+/)[0];
    style.borderWidth = first ?? thickness;
  }
  const brush = mapForeground(attrs.BorderBrush);
  if (brush) style.borderColor = brush;
  if (thickness || brush) style.borderStyle = style.borderStyle ?? "solid";
  const bg = mapForeground(attrs.Background);
  if (bg) style.background = bg;
  const radius = parseLength(attrs.CornerRadius);
  if (radius) style.borderRadius = radius;
  if (/^uniformtofill$/i.test(attrs.Stretch ?? "")) {
    style.overflow = "hidden";
  }
  return style;
}
