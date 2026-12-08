"use client";

import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronRight, Pickaxe } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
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
  gridSpan,
  parseGridColumns,
  parseGridRows,
  xamlAttrsToStyle,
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

function LogoSvg({
  path,
  scale = 1,
  className,
}: {
  path: string;
  scale?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 1024 1024"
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
  if (seenDefault !== defaultSwaped) {
    setSeenDefault(defaultSwaped);
    setSwaped(defaultSwaped);
  }
  const title = attrs.Title ?? "";
  const style = xamlAttrsToStyle(attrs);
  const events = collectXamlEvents(node);

  const toggle = () => {
    if (canSwap) setSwaped((v) => !v);
    if (events.length && onEvents) void onEvents(events);
  };

  return (
    <Card className="shadow-sm" style={style}>
      {(title || canSwap) && (
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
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
      {!swaped && (
        <CardContent className={cn(!title && "pt-4")}>
          {renderChildren(filterRenderableChildren(node))}
        </CardContent>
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
          className="text-sm leading-relaxed text-foreground"
          style={style}
        >
          {renderChildren(filterFlowBlockChildren(node))}
        </div>
      );
    case "paragraph": {
      const kids = filterRenderableChildren(node);
      return (
        <p
          key={key}
          className="whitespace-pre-wrap text-sm leading-relaxed text-foreground"
          style={style}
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
        marginTop: "0.35rem",
        marginBottom: "0.35rem",
        ...style,
      };
      return (
        <ul
          key={key}
          className="flex list-none flex-col gap-1"
          style={listStyle}
        >
          {renderChildren(filterRenderableChildren(node))}
        </ul>
      );
    }
    case "listitem":
      return (
        <li key={key} className="flex items-start gap-2 text-sm" style={style}>
          <span
            className="mt-[0.55em] size-1.5 shrink-0 rounded-full bg-primary"
            aria-hidden
          />
          <div className="min-w-0 flex-1 [&_p]:my-0">
            {renderChildren(filterRenderableChildren(node))}
          </div>
        </li>
      );
    case "textbox": {
      // PCL news: Style InlineCode / BlockCode — markdown-like chips (Template not ported).
      const styleKey = (
        parseStaticResourceKey(node.attrs.Style) ?? ""
      ).toLowerCase();
      const text = nodeText(styledNode);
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
        const blockStyle: CSSProperties = { ...style };
        delete blockStyle.height;
        return (
          <pre
            key={key}
            className="my-2 overflow-x-auto whitespace-pre-wrap rounded-md border border-border/40 bg-muted/60 px-4 py-3 font-mono text-sm leading-relaxed text-foreground"
            style={blockStyle}
          >
            {text}
          </pre>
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
      return (
        <div
          key={key}
          className={cn(
            "flex",
            horizontal ? "flex-row flex-wrap items-center" : "flex-col",
          )}
          style={style}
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
    case "border": {
      const borderStyle = borderAttrsToStyle(attrs);
      const stretchFill = /^uniformtofill$/i.test(attrs.Stretch ?? "");
      return (
        <div
          key={key}
          className={cn(stretchFill && "overflow-hidden")}
          style={borderStyle}
        >
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
    }
    case "grid": {
      const columns = parseGridColumns(extractColumnDefinitions(node));
      const rows = parseGridRows(extractRowDefinitions(node));
      return (
        <div
          key={key}
          className="grid gap-2"
          style={{
            ...style,
            gridTemplateColumns: columns,
            ...(rows ? { gridTemplateRows: rows } : null),
          }}
        >
          {filterRenderableChildren(node).map((child, index) => {
            const col = gridColumnIndex(child.attrs);
            const row = gridRowIndex(child.attrs);
            const colSpan = gridSpan(child.attrs, "column");
            const rowSpan = gridSpan(child.attrs, "row");
            const childStyle: CSSProperties = {};
            if (col != null && colSpan) {
              childStyle.gridColumn = `${col} / span ${colSpan}`;
            } else if (col != null) {
              childStyle.gridColumn = col;
            } else if (colSpan) {
              childStyle.gridColumn = `span ${colSpan}`;
            }
            if (row != null && rowSpan) {
              childStyle.gridRow = `${row} / span ${rowSpan}`;
            } else if (row != null) {
              childStyle.gridRow = row;
            } else if (rowSpan) {
              childStyle.gridRow = `span ${rowSpan}`;
            }
            return (
              <div key={`${key}-cell-${index}`} style={childStyle}>
                {renderNode(child, `${key}-c${index}`, ctx)}
              </div>
            );
          })}
        </div>
      );
    }
    case "textblock": {
      return (
        <p key={key} className="text-sm leading-relaxed text-foreground" style={style}>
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
      return (
        <div
          key={key}
          className={cn(
            "rounded-lg border px-3 py-2 text-xs leading-relaxed",
            hintThemeClass(styledNode),
          )}
          style={style}
          onClick={() => {
            const events = collectXamlEvents(styledNode);
            if (events.length) void ctx.onEvents?.(events);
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
      // Skip GIF/animation; keep the Text placeholder (e.g. 翻译施工中).
      const text = nodeText(styledNode) || attrs.Text || "";
      return (
        <div
          key={key}
          className="flex flex-col items-center justify-center gap-2 py-6 text-primary"
          style={style}
        >
          <Pickaxe className="size-10 opacity-80" aria-hidden />
          {text ? <span className="text-sm font-medium">{text}</span> : null}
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
    <div className={cn("flex flex-col gap-3", className)}>
      {nodes.map((node, index) => renderNode(node, `root-${index}`, ctx))}
    </div>
  );
}
