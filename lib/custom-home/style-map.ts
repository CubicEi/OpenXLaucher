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
      return "var(--destructive)";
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
  if (raw.startsWith("#") || raw.startsWith("rgb") || raw.startsWith("hsl")) return raw;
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

  if (width) style.width = width;
  if (height) style.height = height;
  if (maxHeight) {
    style.maxHeight = maxHeight;
    style.overflow = style.overflow ?? "hidden";
  }
  if (maxWidth) style.maxWidth = maxWidth;
  if (margin) style.margin = margin;
  if (padding) style.padding = padding;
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
