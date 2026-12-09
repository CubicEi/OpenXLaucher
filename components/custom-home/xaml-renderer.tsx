"use client";

import {
  Children,
  Fragment,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { staggerContainer, staggerItem } from "@/lib/motion";
import {
  collectXamlEvents,
  type CustomHomeEvent,
} from "@/lib/custom-home/events";
import { resolveXamlImageSources } from "@/lib/custom-home/image-source";
import { isWhitelistedXamlTag, parseCustomHomeXaml } from "@/lib/custom-home/parse-xaml";
import {
  collectXamlResources,
  emptyXamlResources,
  parseStaticResourceKey,
  resolveNodeAttrs,
  type XamlResourceBag,
} from "@/lib/custom-home/resources";
import {
  borderAttrsToStyle,
  gridCellAlignmentStyle,
  gridSpan,
  parseGridColumns,
  parseGridRows,
  thicknessToCss,
  xamlAttrsToStyle,
  mapForeground,
} from "@/lib/custom-home/style-map";
import type { XamlNode } from "@/lib/custom-home/types";
import { useI18n } from "@/components/i18n/use-i18n";

export type XamlEventDispatcher = (events: CustomHomeEvent[]) => void | Promise<void>;

function nodeText(node: XamlNode): string {
  if (node.tag === "#text") return node.text ?? "";
  if (node.attrs.Text) return node.attrs.Text;
  if (node.text) return node.text;
  return node.children.map(nodeText).join("");
}

/** Decode WPF/XML text: `{}` escape, `&#x000A;` / `&quot;` etc. → real characters. */
function decodeXamlPlainText(raw: string): string {
  let s = raw;
  if (s.startsWith("{}")) s = s.slice(2);
  return s
    .replace(/&#x([0-9a-fA-F]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number(dec)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractBlockCodePanel(root: XamlNode): { title: string; body: string } {
  let title = "";
  let body = "";
  const walk = (n: XamlNode) => {
    const tag = n.tag.toLowerCase();
    if (tag === "textblock" && !title) {
      title = decodeXamlPlainText(n.attrs.Text ?? nodeText(n) ?? "").trim();
    }
    if (tag === "textbox" && !body) {
      body = decodeXamlPlainText(n.attrs.Text ?? nodeText(n) ?? "");
    }
    for (const child of n.children) walk(child);
  };
  walk(root);
  return { title, body };
}

/** Single multi-line code box matching InlineCode look; title left, theme color. */
function BlockCodePanelView({
  title,
  body,
  style,
}: {
  title?: string;
  body: string;
  style?: CSSProperties;
}) {
  return (
    <div
      className="my-2 overflow-x-auto rounded-md border border-border/40 bg-muted/70 px-3 py-2"
      style={style}
    >
      {title ? (
        <div className="mb-1 text-left text-sm font-medium text-primary">{title}</div>
      ) : null}
      <pre className="m-0 whitespace-pre-wrap font-mono text-sm leading-[1.2] text-foreground">
        {body}
      </pre>
    </div>
  );
}

function gridColumnIndex(attrs: XamlNode["attrs"]): number | undefined {
  const raw = attrs["Grid.Column"] ?? attrs.Column;
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n + 1 : undefined;
}

function gridRowIndex(attrs: XamlNode["attrs"]): number | undefined {
  const raw = attrs["Grid.Row"] ?? attrs.Row;
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n + 1 : undefined;
}

function extractColumnDefinitions(node: XamlNode): string | undefined {
  if (node.attrs.ColumnDefinitions) return node.attrs.ColumnDefinitions;
  for (const child of node.children) {
    if (child.tag.toLowerCase() === "grid.columndefinitions") {
      const widths = child.children
        .filter((c) => c.tag.toLowerCase() === "columndefinition")
        .map((c) => c.attrs.Width ?? "*");
      if (widths.length) return widths.join(",");
    }
  }
  return undefined;
}

function extractRowDefinitions(node: XamlNode): string | undefined {
  if (node.attrs.RowDefinitions) return node.attrs.RowDefinitions;
  for (const child of node.children) {
    if (child.tag.toLowerCase() === "grid.rowdefinitions") {
      const heights = child.children
        .filter((c) => c.tag.toLowerCase() === "rowdefinition")
        .map((c) => c.attrs.Height ?? "*");
      if (heights.length) return heights.join(",");
    }
  }
  return undefined;
}

function filterRenderableChildren(node: XamlNode): XamlNode[] {
  return node.children.filter((child) => {
    const tag = child.tag.toLowerCase();
    return !(
      tag === "grid.columndefinitions" ||
      tag === "grid.rowdefinitions" ||
      tag === "columndefinition" ||
      tag === "rowdefinition" ||
      tag === "customeventservice.events" ||
      tag === "customeventcollection" ||
      tag === "customevent" ||
      tag === "resources" ||
      tag.endsWith(".resources") ||
      tag === "resourcedictionary" ||
      tag === "style" ||
      tag === "setter" ||
      tag === "string" ||
      tag === "controltemplate" ||
      tag === "triggers" ||
      tag.endsWith(".triggers")
    );
  });
}

function isWhitespaceOnlyText(node: XamlNode): boolean {
  return node.tag === "#text" && !/\S/.test(node.text ?? "");
}

/** Drop structural whitespace text nodes between FlowDocument block children. */
function filterFlowBlockChildren(node: XamlNode): XamlNode[] {
  return filterRenderableChildren(node).filter((child) => !isWhitespaceOnlyText(child));
}

function renderInlineContent(
  node: XamlNode,
  styledNode: XamlNode,
  renderChildren: (nodes: XamlNode[]) => ReactNode,
): ReactNode {
  const kids = filterRenderableChildren(node);
  if (kids.length > 0) return renderChildren(kids);
  return nodeText(styledNode);
}

function truthyAttr(...values: Array<string | undefined>): boolean {
  return values.some((v) => /^(true|1)$/i.test(v ?? ""));
}

/**
 * PCL icons use mixed coordinate systems (1024×1024, ~512 Wiki glyph, 16×16 Octicons).
 * Hardcoding 0 0 1024 1024 shrinks mid-size paths like WikiIcon.
 */
function estimatePathViewBox(path: string): string {
  const nums = [...path.matchAll(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)].map((m) =>
    Number(m[0]),
  );
  if (nums.length < 4) return "0 0 1024 1024";

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  // Treat consecutive numbers as loose x/y samples — good enough for icon paths.
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = nums[i]!;
    const y = nums[i + 1]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return "0 0 1024 1024";

  const maxCoord = Math.max(Math.abs(minX), Math.abs(minY), Math.abs(maxX), Math.abs(maxY));
  if (maxCoord > 700) return "0 0 1024 1024";
  if (maxCoord <= 24) return "0 0 16 16";

  const pad = Math.max(2, (maxX - minX) * 0.04, (maxY - minY) * 0.04);
  const x0 = Math.min(0, minX) - (minX < 8 ? 0 : pad);
  const y0 = Math.min(0, minY) - (minY < 8 ? 0 : pad);
  const w = Math.max(maxX - x0 + pad, 1);
  const h = Math.max(maxY - y0 + pad, 1);
  // Square viewBox keeps icon optically centered in size-* boxes.
  const side = Math.ceil(Math.max(w, h));
  return `${x0} ${y0} ${side} ${side}`;
}

function LogoSvg({
  path,
  scale = 1,
  className,
}: {
  path: string;
  scale?: number;
  className?: string;
}) {
  const viewBox = estimatePathViewBox(path);
  return (
    <svg
      viewBox={viewBox}
      className={cn("size-4 shrink-0", className)}
      style={{ transform: scale !== 1 ? `scale(${scale})` : undefined }}
      aria-hidden
    >
      <path d={path} fill="currentColor" />
    </svg>
  );
}

function XamlImage({
  source,
  fallbackSource,
  loadingSource,
  alt,
  style,
  className,
  baseDir,
}: {
  source?: string;
  fallbackSource?: string;
  loadingSource?: string;
  alt?: string;
  style?: CSSProperties;
  className?: string;
  baseDir?: string;
}) {
  const requestKey = `${source ?? ""}|${fallbackSource ?? ""}|${loadingSource ?? ""}|${baseDir ?? ""}`;
  const [imgState, setImgState] = useState<{
    key: string;
    src: string | null;
    fallback: string | null;
    loading: string | null;
    phase: "loading" | "ready" | "empty";
  }>({
    key: requestKey,
    src: null,
    fallback: null,
    loading: null,
    phase: "loading",
  });

  if (imgState.key !== requestKey) {
    setImgState({
      key: requestKey,
      src: null,
      fallback: null,
      loading: null,
      phase: "loading",
    });
  }

  useEffect(() => {
    let cancelled = false;
    void resolveXamlImageSources({
      source,
      fallbackSource,
      loadingSource,
      baseDir,
    }).then((resolved) => {
      if (cancelled) return;
      if (resolved.primary) {
        setImgState({
          key: requestKey,
          src: resolved.primary,
          fallback: resolved.fallback,
          loading: resolved.loading,
          phase: "ready",
        });
      } else if (resolved.fallback) {
        setImgState({
          key: requestKey,
          src: resolved.fallback,
          fallback: null,
          loading: resolved.loading,
          phase: "ready",
        });
      } else {
        setImgState({
          key: requestKey,
          src: null,
          fallback: null,
          loading: resolved.loading,
          phase: "empty",
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [source, fallbackSource, loadingSource, baseDir, requestKey]);

  const { src, fallback, loading, phase } = imgState;

  if (phase === "empty") return null;

  const display = phase === "loading" && loading ? loading : src;
  if (!display) {
    return (
      <div
        className={cn("h-8 w-8 animate-pulse rounded bg-muted/60", className)}
        style={style}
        aria-hidden
      />
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={display}
      alt={alt ?? ""}
      className={cn("max-w-full object-contain", className)}
      style={style}
      onError={(e) => {
        if (fallback && e.currentTarget.src !== fallback) {
          e.currentTarget.src = fallback;
          return;
        }
        e.currentTarget.style.display = "none";
      }}
    />
  );
}

function MyCardExpandBody({
  open,
  expandSeq,
  staggerOnMount,
  contentClassName,
  children,
}: {
  open: boolean;
  /** Bumps on each expand so stagger replays. */
  expandSeq: number;
  /** False when card starts open — avoid first-paint stagger flash. */
  staggerOnMount: boolean;
  contentClassName?: string;
  children: ReactNode;
}) {
  const items = Children.toArray(children);
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="mycard-expand"
          className="overflow-hidden"
          initial={{ height: 0, opacity: 0.85 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{
            height: { duration: 0.22, ease: [0.22, 1, 0.36, 1] },
            opacity: { duration: 0.14 },
          }}
        >
          <CardContent className={contentClassName}>
            <motion.div
              key={`stagger-${expandSeq}`}
              className="flex flex-col"
              variants={staggerContainer}
              initial={staggerOnMount ? "initial" : false}
              animate="animate"
            >
              {items.map((child, index) => (
                <motion.div key={index} variants={staggerItem}>
                  {child}
                </motion.div>
              ))}
            </motion.div>
          </CardContent>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function MyCardView({
  node,
  renderChildren,
  onEvents,
}: {
  node: XamlNode;
  renderChildren: (nodes: XamlNode[]) => ReactNode;
  onEvents?: XamlEventDispatcher;
}) {
  const attrs = node.attrs;
  const canSwap = truthyAttr(attrs.CanSwap);
  // PCL 2.10.6+ IsSwapped; older IsSwaped
  const defaultSwaped = truthyAttr(attrs.IsSwapped, attrs.IsSwaped);
  const [swaped, setSwaped] = useState(defaultSwaped);
  const [seenDefault, setSeenDefault] = useState(defaultSwaped);
  const [expandSeq, setExpandSeq] = useState(0);
  if (seenDefault !== defaultSwaped) {
    setSeenDefault(defaultSwaped);
    setSwaped(defaultSwaped);
  }
  const title = (attrs.Title ?? "").trim();
  const styleKey = (parseStaticResourceKey(attrs.Style) ?? "").toLowerCase();
  const style = xamlAttrsToStyle(attrs);
  const events = collectXamlEvents(node);
  // Generic PCL cards: Title / CanSwap / Style=Card.
  // Untitled shells (hint Border, footer chrome, etc.) render transparent — no bg-card.
  const useCardChrome = Boolean(title) || canSwap || styleKey === "card";
  const kids = filterRenderableChildren(node);
  const bodyNodes = renderChildren(kids);
  const contentClassName = cn("px-0 pb-1", title ? "pt-0" : "pt-3");
  // Stagger when expanding from collapsed, or when the card starts collapsed.
  const staggerOnMount = expandSeq > 0 || defaultSwaped;

  const toggle = () => {
    if (canSwap) {
      setSwaped((collapsed) => {
        if (collapsed) setExpandSeq((n) => n + 1);
        return !collapsed;
      });
    }
    if (events.length && onEvents) void onEvents(events);
  };

  if (!useCardChrome) {
    // PCL often uses Margin top -2 on hint shells; negative top clips BorderThickness.
    const shellStyle: CSSProperties = { ...style, overflow: "visible" };
    const marginRaw = attrs.Margin?.trim();
    if (marginRaw) {
      const parts = marginRaw.split(",").map((p) => Number(p.trim()));
      if (parts.length >= 4 && Number.isFinite(parts[1]) && parts[1]! < 0) {
        shellStyle.margin = thicknessToCss(
          `${parts[0]},0,${parts[2]},${parts[3]}`,
        );
      } else if (
        parts.length === 2 &&
        Number.isFinite(parts[1]) &&
        parts[1]! < 0
      ) {
        shellStyle.margin = thicknessToCss(`${parts[0]},0`);
      }
    }
    return (
      <div
        className="bg-transparent shadow-none ring-0"
        style={shellStyle}
        data-xaml-clickable={events.length ? "" : undefined}
        onClick={
          events.length
            ? () => {
                void onEvents?.(events);
              }
            : undefined
        }
      >
        {bodyNodes}
      </div>
    );
  }

  return (
    <Card className="gap-0 py-0 shadow-sm" style={style}>
      {(title || canSwap) && (
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 px-4 py-2.5">
          <CardTitle className="text-sm font-semibold">{title}</CardTitle>
          {canSwap ? (
            <button
              type="button"
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
              onClick={toggle}
              aria-expanded={!swaped}
            >
              {swaped ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
          ) : events.length > 0 ? (
            <button type="button" className="sr-only" onClick={() => void onEvents?.(events)}>
              activate
            </button>
          ) : null}
        </CardHeader>
      )}
      {canSwap ? (
        <MyCardExpandBody
          open={!swaped}
          expandSeq={expandSeq}
          staggerOnMount={staggerOnMount}
          contentClassName={contentClassName}
        >
          {bodyNodes}
        </MyCardExpandBody>
      ) : (
        <CardContent className={contentClassName}>{bodyNodes}</CardContent>
      )}
    </Card>
  );
}

function MyListItemView({
  node,
  onEvents,
  baseDir,
}: {
  node: XamlNode;
  onEvents?: XamlEventDispatcher;
  baseDir?: string;
}) {
  const title = node.attrs.Title ?? (nodeText(node) || "…");
  const info = node.attrs.Info ?? "";
  const logo = node.attrs.Logo ?? "";
  const style = xamlAttrsToStyle(node.attrs);
  const events = collectXamlEvents(node);
  const clickable = /^clickable$/i.test(node.attrs.Type ?? "");

  const content = (
    <>
      {logo ? (
        <XamlImage
          source={logo}
          baseDir={baseDir}
          className="size-8 shrink-0 rounded object-contain"
          alt=""
        />
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{title}</span>
        {info ? (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">{info}</span>
        ) : null}
      </span>
    </>
  );

  if (!clickable) {
    return (
      <div className="flex w-full items-center gap-2 px-2 py-1.5" style={style} title={node.attrs.ToolTip}>
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-muted/60"
      style={style}
      title={node.attrs.ToolTip}
      onClick={() => {
        if (events.length && onEvents) void onEvents(events);
      }}
    >
      {content}
    </button>
  );
}

function ActionControl({
  node,
  variant,
  onEvents,
  resources,
}: {
  node: XamlNode;
  variant: "button" | "text" | "icon";
  onEvents?: XamlEventDispatcher;
  resources: XamlResourceBag;
}) {
  const attrs = resolveNodeAttrs(node.attrs, resources, node.tag);
  const resolvedNode: XamlNode = { ...node, attrs };
  const label = nodeText(resolvedNode) || attrs.ToolTip || "…";
  const style = xamlAttrsToStyle(attrs);
  const events = collectXamlEvents(resolvedNode);
  const colorType = (attrs.ColorType ?? "").toLowerCase();
  const highlight = colorType === "highlight";
  const danger = colorType === "red";
  const logo = attrs.Logo ?? "";
  const logoScale = Number(attrs.LogoScale ?? "1") || 1;
  const isSvgPath =
    logo.length > 8 &&
    !/^https?:/i.test(logo) &&
    !/^pack:/i.test(logo) &&
    !/^\{StaticResource/i.test(logo) &&
    !/[\\/]/.test(logo);

  const onClick = () => {
    if (events.length && onEvents) void onEvents(events);
  };

  const icon = isSvgPath ? <LogoSvg path={logo} scale={logoScale} /> : null;

  if (variant === "text") {
    return (
      <button
        type="button"
        className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-2 hover:underline"
        style={style}
        title={attrs.ToolTip}
        onClick={onClick}
      >
        {icon}
        {label}
      </button>
    );
  }

  if (variant === "icon" && !attrs.Text && isSvgPath) {
    const theme = (attrs.Theme ?? "Color").toLowerCase();
    return (
      <button
        type="button"
        className={cn(
          "inline-flex items-center justify-center rounded-md p-1.5",
          theme === "red"
            ? "text-destructive hover:bg-destructive/10"
            : theme === "white"
              ? "text-white hover:bg-white/10"
              : theme === "black"
                ? "text-foreground hover:bg-muted"
                : "text-primary hover:bg-primary/10",
        )}
        style={style}
        title={attrs.ToolTip}
        onClick={onClick}
      >
        <LogoSvg path={logo} scale={logoScale} className="size-5" />
      </button>
    );
  }

  return (
    <Button
      type="button"
      size="sm"
      variant={danger ? "destructive" : highlight ? "default" : "outline"}
      className="gap-1.5"
      style={style}
      title={attrs.ToolTip}
      onClick={onClick}
    >
      {icon}
      {label}
    </Button>
  );
}

function hintThemeClass(node: XamlNode): string {
  const theme = (node.attrs.Theme ?? "").toLowerCase();
  if (theme === "red") {
    return "border-destructive/40 bg-destructive/10 text-destructive";
  }
  if (theme === "yellow") {
    return "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200";
  }
  if (theme === "blue") {
    return "border-sky-500/40 bg-sky-500/10 text-sky-900 dark:text-sky-200";
  }
  // Legacy IsWarn (default True → yellow)
  const warn = !/^(false|0)$/i.test(node.attrs.IsWarn ?? "True");
  return warn
    ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200"
    : "border-primary/30 bg-primary/5 text-foreground";
}

type RenderCtx = {
  onEvents?: XamlEventDispatcher;
  baseDir?: string;
  resources: XamlResourceBag;
};

function renderNode(node: XamlNode, key: string, ctx: RenderCtx): ReactNode {
  const tag = node.tag;
  const lower = tag.toLowerCase();
  const attrs = resolveNodeAttrs(node.attrs, ctx.resources, tag);
  const styledNode: XamlNode = { ...node, attrs };
  const style = xamlAttrsToStyle(attrs);

  const renderChildren = (nodes: XamlNode[]) =>
    nodes.map((child, index) => renderNode(child, `${key}-${index}`, ctx));

  // Mixed-content text nodes from preserveOrder parsing.
  if (lower === "#text") {
    const text = node.text ?? "";
    if (!text) return null;
    return <Fragment key={key}>{text}</Fragment>;
  }

  // Soft-load: unknown tags render empty, or passthrough recognizable children.
  if (!isWhitelistedXamlTag(tag) && lower !== "openxcustomhomeroot") {
    if (process.env.NODE_ENV === "development") {
      console.debug("[custom-home] soft-skip tag", tag);
    }
    const kids = filterRenderableChildren(node);
    if (kids.length === 0) return null;
    return <Fragment key={key}>{renderChildren(kids)}</Fragment>;
  }

  switch (lower) {
    case "flowdocumentscrollviewer":
    case "flowdocument":
      return (
        <div
          key={key}
          className="text-sm leading-[1.2] text-foreground"
          style={style}
        >
          {renderChildren(filterFlowBlockChildren(node))}
        </div>
      );
    case "paragraph": {
      const kids = filterRenderableChildren(node);
      // Prefer 1.2 line-height; drop WPF LineHeight px if present so CSS leading wins.
      const paragraphStyle: CSSProperties = { ...style, lineHeight: 1.2 };
      return (
        <p
          key={key}
          className="whitespace-pre-wrap text-sm leading-[1.2] text-foreground"
          style={paragraphStyle}
        >
          {kids.length > 0 ? renderChildren(kids) : nodeText(styledNode)}
        </p>
      );
    }
    case "bold":
      return (
        <strong key={key} className="font-semibold" style={style}>
          {renderInlineContent(node, styledNode, renderChildren)}
        </strong>
      );
    case "italic":
      return (
        <em key={key} style={style}>
          {renderInlineContent(node, styledNode, renderChildren)}
        </em>
      );
    case "underline":
      return (
        <span key={key} className="underline underline-offset-2" style={style}>
          {renderInlineContent(node, styledNode, renderChildren)}
        </span>
      );
    case "span":
      return (
        <span key={key} style={style}>
          {renderInlineContent(node, styledNode, renderChildren)}
        </span>
      );
    case "run":
      return (
        <span key={key} style={style}>
          {attrs.Text ?? nodeText(styledNode)}
        </span>
      );
    case "list": {
      // TargetType List usually sets Margin="20,6,0,6" — nested lists accumulate indent.
      const listStyle: CSSProperties = {
        marginLeft: "1.25rem",
        marginTop: "0.25rem",
        marginBottom: "0.25rem",
        ...style,
      };
      return (
        <ul
          key={key}
          className="flex list-none flex-col gap-0.5"
          style={listStyle}
        >
          {renderChildren(filterRenderableChildren(node))}
        </ul>
      );
    }
    case "listitem":
      return (
        <li
          key={key}
          className="flex items-start gap-2 text-sm leading-[1.2]"
          style={style}
        >
          {/* Align dot to first-line cap box at 1.2 leading (text-sm ≈ 0.875rem). */}
          <span
            className="mt-[0.35em] size-1.5 shrink-0 rounded-full bg-primary"
            aria-hidden
          />
          <div className="min-w-0 flex-1 leading-[1.2] [&_p]:!my-0 [&_p]:leading-[1.2]">
            {renderChildren(filterRenderableChildren(node))}
          </div>
        </li>
      );
    case "textbox": {
      // PCL news: Style InlineCode / BlockCode — markdown-like chips (Template not ported).
      const styleKey = (
        parseStaticResourceKey(node.attrs.Style) ?? ""
      ).toLowerCase();
      const text = decodeXamlPlainText(node.attrs.Text ?? nodeText(styledNode));
      if (styleKey === "inlinecode" || styleKey.includes("inline")) {
        const inlineStyle: CSSProperties = { ...style };
        delete inlineStyle.height;
        delete inlineStyle.margin;
        return (
          <code
            key={key}
            className="mx-0.5 inline rounded-md border border-border/40 bg-muted/70 px-1.5 py-0.5 font-mono text-[0.85em] leading-none text-foreground"
            style={inlineStyle}
          >
            {text}
          </code>
        );
      }
      if (styleKey === "blockcode" || styleKey.includes("block")) {
        // Prefer parent BlockCodeBorder panel; standalone still uses one unified box.
        return (
          <BlockCodePanelView
            key={key}
            body={text}
            style={{ ...style, height: undefined }}
          />
        );
      }
      return (
        <span
          key={key}
          className="inline rounded-md bg-muted/50 px-1 font-mono text-sm"
          style={style}
        >
          {text}
        </span>
      );
    }
    case "linebreak":
      return <br key={key} />;
    case "hyperlink": {
      const href = attrs.NavigateUri ?? attrs.EventData ?? "";
      const label = nodeText(styledNode) || href || "…";
      const events = collectXamlEvents(styledNode);
      const openEvents: CustomHomeEvent[] =
        events.length > 0
          ? events
          : href
            ? [{ type: "打开网页", data: href }]
            : [];
      if (openEvents.length) {
        return (
          <button
            key={key}
            type="button"
            className="inline text-primary underline underline-offset-2 hover:opacity-90"
            style={style}
            title={attrs.ToolTip ?? href}
            onClick={() => {
              if (ctx.onEvents) void ctx.onEvents(openEvents);
            }}
          >
            {label}
          </button>
        );
      }
      return (
        <span key={key} className="text-primary underline" style={style}>
          {label}
        </span>
      );
    }
    case "stackpanel": {
      const horizontal = /^horizontal$/i.test(attrs.Orientation ?? "");
      // Prefer margin-driven spacing (WPF) so negative margins can overlay badges.
      // PCL ContentStack uses top=40 to clear an overlaid card title; OpenX title is in CardHeader.
      const styleKey = (parseStaticResourceKey(node.attrs.Style) ?? "").toLowerCase();
      let panelStyle: CSSProperties = style;
      if (styleKey === "contentstack") {
        panelStyle = {
          ...style,
          margin: undefined,
          marginLeft: 20,
          marginRight: 20,
          marginTop: 8,
          marginBottom: 16,
        };
      } else {
        // Root Custom.xaml often uses Margin="0,-10,0,0" to tuck under PCL chrome.
        // Under OpenX panel title + overflow-y-auto that pulls the first Border into the clip edge.
        const marginRaw = (node.attrs.Margin ?? attrs.Margin ?? "").trim();
        if (marginRaw) {
          const parts = marginRaw.split(",").map((p) => Number(p.trim()));
          if (
            parts.length >= 4 &&
            parts[0] === 0 &&
            parts[2] === 0 &&
            Number.isFinite(parts[1]) &&
            parts[1]! < 0
          ) {
            panelStyle = {
              ...style,
              margin: thicknessToCss(`0,0,0,${parts[3] ?? 0}`),
            };
          }
        }
      }
      return (
        <div
          key={key}
          className={cn(
            "flex",
            horizontal ? "flex-row flex-wrap items-center" : "flex-col",
          )}
          style={panelStyle}
        >
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
    }
    case "wrappanel":
      return (
        <div
          key={key}
          className="flex flex-row flex-wrap items-center gap-1"
          style={style}
        >
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
    case "dockpanel":
      return (
        <div key={key} className="flex flex-col" style={style}>
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
    case "canvas":
      return (
        <div key={key} className="relative" style={style}>
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
    case "scrollviewer":
      return (
        <div key={key} className="max-h-full overflow-auto" style={style}>
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
    case "blockuicontainer":
      return (
        <Fragment key={key}>{renderChildren(filterRenderableChildren(node))}</Fragment>
      );
    case "border": {
      const borderStyleKey = (
        parseStaticResourceKey(node.attrs.Style) ?? ""
      ).toLowerCase();
      // PCL BlockCodeBorder + title TextBlock + BlockCode TextBox → one InlineCode-like multi-line box.
      if (borderStyleKey === "blockcodeborder" || borderStyleKey.includes("blockcode")) {
        const { title, body } = extractBlockCodePanel(node);
        return (
          <BlockCodePanelView
            key={key}
            title={title}
            body={body}
          />
        );
      }
      const borderStyle = borderAttrsToStyle(attrs);
      const stretchFill = /^uniformtofill$/i.test(attrs.Stretch ?? "");
      return (
        <div
          key={key}
          className={cn(
            "box-border",
            stretchFill ? "overflow-hidden" : "overflow-visible",
          )}
          style={borderStyle}
        >
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
    }
    case "grid": {
      const columns = parseGridColumns(extractColumnDefinitions(node));
      const rows = parseGridRows(extractRowDefinitions(node));
      const gridKids = filterRenderableChildren(node);
      // WPF default: missing Grid.Row/Column → (0,0); multiple children overlay in one cell.
      const anyExplicitCell = gridKids.some(
        (child) =>
          gridColumnIndex(child.attrs) != null || gridRowIndex(child.attrs) != null,
      );
      const placements = gridKids.map((child, index) => {
        const col = gridColumnIndex(child.attrs) ?? 1;
        const row = gridRowIndex(child.attrs) ?? 1;
        return { child, index, col, row };
      });
      const cellCounts = new Map<string, number>();
      for (const p of placements) {
        const cellKey = `${p.col}:${p.row}`;
        cellCounts.set(cellKey, (cellCounts.get(cellKey) ?? 0) + 1);
      }
      return (
        <div
          key={key}
          className={cn("grid", anyExplicitCell ? "gap-2" : "gap-0")}
          style={{
            ...style,
            gridTemplateColumns: columns,
            ...(rows ? { gridTemplateRows: rows } : null),
          }}
        >
          {placements.map(({ child, index, col, row }) => {
            const colSpan = gridSpan(child.attrs, "column");
            const rowSpan = gridSpan(child.attrs, "row");
            const overlay = (cellCounts.get(`${col}:${row}`) ?? 0) > 1;
            const childStyle: CSSProperties = {
              gridColumn: colSpan ? `${col} / span ${colSpan}` : col,
              gridRow: rowSpan ? `${row} / span ${rowSpan}` : row,
              // Alignment belongs on the cell wrapper; inner styles alone still stretch and block clicks.
              ...gridCellAlignmentStyle(child.attrs),
              // WPF null Background passes hits through; CSS stretched boxes do not.
              ...(overlay ? { pointerEvents: "none" as const } : null),
            };
            return (
              <div
                key={`${key}-cell-${index}`}
                data-xaml-overlay-cell={overlay ? "" : undefined}
                style={childStyle}
              >
                {renderNode(child, `${key}-c${index}`, ctx)}
              </div>
            );
          })}
        </div>
      );
    }
    case "textblock": {
      const fgRaw = node.attrs.Foreground ?? attrs.Foreground ?? "";
      const mappedFg = mapForeground(fgRaw);
      // PCL news hint stacks a fully transparent twin TextBlock — skip so it doesn't add height.
      if (
        mappedFg === "transparent" ||
        /^#00000000$/i.test(fgRaw.trim()) ||
        /^transparent$/i.test(fgRaw.trim())
      ) {
        return null;
      }
      return (
        <p
          key={key}
          className="text-sm leading-[1.2] text-foreground"
          style={style}
        >
          {nodeText(styledNode)}
        </p>
      );
    }
    case "image":
    case "myimage": {
      const stretch = (attrs.Stretch ?? "").toLowerCase();
      const cover = stretch === "uniformtofill" || stretch === "fill";
      return (
        <XamlImage
          key={key}
          source={attrs.Source ?? attrs.Path}
          fallbackSource={attrs.FallbackSource}
          loadingSource={attrs.LoadingSource}
          alt={attrs.ToolTip ?? ""}
          className={cn(
            cover ? "h-full w-full object-cover" : "max-w-full object-contain",
          )}
          style={style}
          baseDir={ctx.baseDir}
        />
      );
    }
    case "mycard":
      return (
        <MyCardView
          key={key}
          node={styledNode}
          renderChildren={renderChildren}
          onEvents={ctx.onEvents}
        />
      );
    case "myhint": {
      const hintEvents = collectXamlEvents(styledNode);
      return (
        <div
          key={key}
          className={cn(
            "rounded-lg border px-3 py-2 text-xs leading-relaxed",
            hintThemeClass(styledNode),
          )}
          style={style}
          data-xaml-clickable={hintEvents.length ? "" : undefined}
          onClick={() => {
            if (hintEvents.length) void ctx.onEvents?.(hintEvents);
          }}
        >
          {nodeText(styledNode)}
        </div>
      );
    }
    case "mybutton":
      return (
        <ActionControl
          key={key}
          node={styledNode}
          variant="button"
          onEvents={ctx.onEvents}
          resources={ctx.resources}
        />
      );
    case "mytextbutton":
      return (
        <ActionControl
          key={key}
          node={styledNode}
          variant="text"
          onEvents={ctx.onEvents}
          resources={ctx.resources}
        />
      );
    case "mylistitem":
      return (
        <MyListItemView
          key={key}
          node={styledNode}
          onEvents={ctx.onEvents}
          baseDir={ctx.baseDir}
        />
      );
    case "myiconbutton":
    case "myicontextbutton":
      return (
        <ActionControl
          key={key}
          node={styledNode}
          variant="icon"
          onEvents={ctx.onEvents}
          resources={ctx.resources}
        />
      );
    case "myloading": {
      // Use the same spinning ring as aggregate search; keep the Text caption.
      const text = nodeText(styledNode) || attrs.Text || "";
      return (
        <div
          key={key}
          className="flex flex-col items-center justify-center gap-3 py-6 text-muted-foreground"
          style={style}
        >
          <Loader2 className="size-8 animate-spin text-primary" aria-hidden />
          {text ? <span className="text-sm font-medium text-primary">{text}</span> : null}
        </div>
      );
    }
    case "contentcontrol": {
      const templateKey = parseStaticResourceKey(attrs.Template);
      const content = attrs.Content ?? nodeText(styledNode);
      if (templateKey?.toLowerCase() === "separator" || content) {
        return (
          <div
            key={key}
            className="my-3 flex items-center gap-3 text-sm text-muted-foreground"
            style={style}
          >
            <div className="h-px flex-1 bg-border" />
            <span className="shrink-0 tracking-widest">{content}</span>
            <div className="h-px flex-1 bg-border" />
          </div>
        );
      }
      return (
        <Fragment key={key}>{renderChildren(filterRenderableChildren(node))}</Fragment>
      );
    }
    case "openxcustomhomeroot":
      return <Fragment key={key}>{renderChildren(filterRenderableChildren(node))}</Fragment>;
    default:
      return (
        <div key={key} style={style}>
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
  }
}

export function XamlRenderer({
  xaml,
  onEvents,
  className,
  imageBaseDir,
}: {
  xaml: string;
  onEvents?: XamlEventDispatcher;
  className?: string;
  /** Directory of Custom.xaml for resolving relative image paths. */
  imageBaseDir?: string;
}) {
  const { t } = useI18n();
  const parsed = useMemo(() => {
    try {
      const nodes = parseCustomHomeXaml(xaml);
      return {
        nodes,
        resources: collectXamlResources(nodes),
      };
    } catch {
      return null;
    }
  }, [xaml]);

  if (!parsed) {
    return (
      <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
        {t("home.customHome.parseError")}
      </div>
    );
  }

  const { nodes, resources } = parsed;

  if (nodes.length === 0) {
    return (
      <div className="text-sm text-muted-foreground">{t("home.customHome.emptyXaml")}</div>
    );
  }

  const ctx: RenderCtx = {
    onEvents,
    baseDir: imageBaseDir,
    resources: resources ?? emptyXamlResources(),
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-3",
        // Overlay Grid cells use pointer-events:none; restore hits on interactive controls.
        "[&_[data-xaml-overlay-cell]_button]:pointer-events-auto",
        "[&_[data-xaml-overlay-cell]_a]:pointer-events-auto",
        "[&_[data-xaml-overlay-cell]_[role=button]]:pointer-events-auto",
        "[&_[data-xaml-overlay-cell]_[data-xaml-clickable]]:pointer-events-auto",
        className,
      )}
    >
      {nodes.map((node, index) => renderNode(node, `root-${index}`, ctx))}
    </div>
  );
}
