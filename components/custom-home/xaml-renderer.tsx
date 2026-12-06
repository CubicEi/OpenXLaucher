"use client";

import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  collectXamlEvents,
  type CustomHomeEvent,
} from "@/lib/custom-home/events";
import { isWhitelistedXamlTag, parseCustomHomeXaml } from "@/lib/custom-home/parse-xaml";
import { parseGridColumns, xamlAttrsToStyle } from "@/lib/custom-home/style-map";
import type { XamlNode } from "@/lib/custom-home/types";
import { useI18n } from "@/components/i18n/use-i18n";

export type XamlEventDispatcher = (events: CustomHomeEvent[]) => void | Promise<void>;

function nodeText(node: XamlNode): string {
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
      tag === "customevent"
    );
  });
}

function UnknownTag({ tag }: { tag: string }) {
  const { t } = useI18n();
  return (
    <div className="flex items-start gap-2 rounded-lg border border-dashed border-amber-500/40 bg-amber-500/5 px-2.5 py-2 text-xs text-amber-700 dark:text-amber-300">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <span>{t("home.customHome.unsupportedControl", { tag })}</span>
    </div>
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
  const canSwap = /^(true|1)$/i.test(node.attrs.CanSwap ?? "");
  const defaultSwaped = /^(true|1)$/i.test(node.attrs.IsSwaped ?? "");
  const [swaped, setSwaped] = useState(defaultSwaped);
  const title = node.attrs.Title ?? "";
  const style = xamlAttrsToStyle(node.attrs);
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

function ActionControl({
  node,
  variant,
  onEvents,
}: {
  node: XamlNode;
  variant: "button" | "text" | "list" | "icon";
  onEvents?: XamlEventDispatcher;
}) {
  const label = nodeText(node) || node.attrs.ToolTip || "…";
  const style = xamlAttrsToStyle(node.attrs);
  const events = collectXamlEvents(node);
  const colorType = (node.attrs.ColorType ?? "").toLowerCase();
  const highlight = colorType === "highlight";
  const danger = colorType === "red";

  const onClick = () => {
    if (events.length && onEvents) void onEvents(events);
  };

  if (variant === "text") {
    return (
      <button
        type="button"
        className="text-sm text-primary underline-offset-2 hover:underline"
        style={style}
        title={node.attrs.ToolTip}
        onClick={onClick}
      >
        {label}
      </button>
    );
  }

  if (variant === "list") {
    return (
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted/60"
        style={style}
        title={node.attrs.ToolTip}
        onClick={onClick}
      >
        {label}
      </button>
    );
  }

  return (
    <Button
      type="button"
      size="sm"
      variant={danger ? "destructive" : highlight ? "default" : "outline"}
      className={cn(variant === "icon" && "gap-1.5")}
      style={style}
      title={node.attrs.ToolTip}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

function renderNode(
  node: XamlNode,
  key: string,
  onEvents: XamlEventDispatcher | undefined,
  unsupportedLabel: (tag: string) => string,
): ReactNode {
  const tag = node.tag;
  const lower = tag.toLowerCase();
  const style = xamlAttrsToStyle(node.attrs);

  const renderChildren = (nodes: XamlNode[]) =>
    nodes.map((child, index) =>
      renderNode(child, `${key}-${index}`, onEvents, unsupportedLabel),
    );

  if (!isWhitelistedXamlTag(tag) && lower !== "openxcustomhomeroot") {
    return <UnknownTag key={key} tag={tag} />;
  }

  switch (lower) {
    case "stackpanel": {
      const horizontal = /^horizontal$/i.test(node.attrs.Orientation ?? "");
      return (
        <div
          key={key}
          className={cn("flex", horizontal ? "flex-row flex-wrap items-center gap-2" : "flex-col gap-2")}
          style={style}
        >
          {renderChildren(filterRenderableChildren(node))}
        </div>
      );
    }
    case "grid": {
      const columns = parseGridColumns(extractColumnDefinitions(node));
      return (
        <div
          key={key}
          className="grid gap-2"
          style={{ ...style, gridTemplateColumns: columns }}
        >
          {filterRenderableChildren(node).map((child, index) => {
            const childStyle: CSSProperties = {
              gridColumn: gridColumnIndex(child.attrs),
              gridRow: gridRowIndex(child.attrs),
            };
            return (
              <div key={`${key}-cell-${index}`} style={childStyle}>
                {renderNode(child, `${key}-c${index}`, onEvents, unsupportedLabel)}
              </div>
            );
          })}
        </div>
      );
    }
    case "textblock": {
      return (
        <p key={key} className="text-sm leading-relaxed text-foreground" style={style}>
          {nodeText(node)}
        </p>
      );
    }
    case "image":
    case "myimage": {
      const src = node.attrs.Source ?? node.attrs.Path ?? "";
      if (!src || src.startsWith("pack://")) {
        return (
          <div
            key={key}
            className="flex h-12 items-center justify-center rounded-md bg-muted text-[11px] text-muted-foreground"
            style={style}
          >
            {unsupportedLabel("pack:// image")}
          </div>
        );
      }
      return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={key}
          src={src}
          alt={node.attrs.ToolTip ?? ""}
          className="max-w-full object-contain"
          style={style}
        />
      );
    }
    case "mycard":
      return (
        <MyCardView
          key={key}
          node={node}
          renderChildren={renderChildren}
          onEvents={onEvents}
        />
      );
    case "myhint": {
      const warn = !/^(false|0)$/i.test(node.attrs.IsWarn ?? "True");
      return (
        <div
          key={key}
          className={cn(
            "rounded-lg border px-3 py-2 text-xs leading-relaxed",
            warn
              ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200"
              : "border-primary/30 bg-primary/5 text-foreground",
          )}
          style={style}
          onClick={() => {
            const events = collectXamlEvents(node);
            if (events.length) void onEvents?.(events);
          }}
        >
          {nodeText(node)}
        </div>
      );
    }
    case "mybutton":
      return <ActionControl key={key} node={node} variant="button" onEvents={onEvents} />;
    case "mytextbutton":
      return <ActionControl key={key} node={node} variant="text" onEvents={onEvents} />;
    case "mylistitem":
      return <ActionControl key={key} node={node} variant="list" onEvents={onEvents} />;
    case "myiconbutton":
    case "myicontextbutton":
      return <ActionControl key={key} node={node} variant="icon" onEvents={onEvents} />;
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
}: {
  xaml: string;
  onEvents?: XamlEventDispatcher;
  className?: string;
}) {
  const { t } = useI18n();
  const nodes = useMemo(() => {
    try {
      return parseCustomHomeXaml(xaml);
    } catch {
      return null;
    }
  }, [xaml]);

  if (!nodes) {
    return (
      <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
        {t("home.customHome.parseError")}
      </div>
    );
  }

  if (nodes.length === 0) {
    return (
      <div className="text-sm text-muted-foreground">{t("home.customHome.emptyXaml")}</div>
    );
  }

  const unsupportedLabel = (tag: string) =>
    t("home.customHome.unsupportedControl", { tag });

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {nodes.map((node, index) =>
        renderNode(node, `root-${index}`, onEvents, unsupportedLabel),
      )}
    </div>
  );
}
