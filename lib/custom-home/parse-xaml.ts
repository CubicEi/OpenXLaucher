import { XMLParser } from "fast-xml-parser";
import type { XamlAttrMap, XamlNode } from "@/lib/custom-home/types";

/**
 * preserveOrder keeps mixed content (Paragraph text + Bold/Hyperlink) in sequence.
 * Attributes live on sibling `:@` objects.
 */
const PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  allowBooleanAttributes: true,
  trimValues: false,
  commentPropName: false,
  processEntities: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  preserveOrder: true,
});

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Strip common XAML noise that can break strict XML. */
function sanitizeXamlFragment(xml: string): string {
  return stripBom(xml)
    .replace(/\r\n/g, "\n")
    .replace(/\sxmlns(?::\w+)?="[^"]*"/g, "");
}

/** Wrap multi-root PCL fragments so the XML parser has a single root. */
function ensureSingleRoot(xml: string): string {
  const trimmed = sanitizeXamlFragment(xml).trim();
  if (!trimmed) return "<OpenXCustomHomeRoot />";
  if (/^<\?xml/i.test(trimmed)) {
    const withoutDecl = trimmed.replace(/^<\?xml[\s\S]*?\?>\s*/i, "");
    return `<OpenXCustomHomeRoot>${withoutDecl}</OpenXCustomHomeRoot>`;
  }
  return `<OpenXCustomHomeRoot>${trimmed}</OpenXCustomHomeRoot>`;
}

function localTagName(raw: string): string {
  const name = raw.includes(":") ? raw.slice(raw.lastIndexOf(":") + 1) : raw;
  return name;
}

type OrderedEntry = Record<string, unknown>;

function attrsFromOrdered(entry: OrderedEntry): XamlAttrMap {
  const meta = entry[":@"];
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  const clean: XamlAttrMap = {};
  for (const [key, val] of Object.entries(meta as Record<string, unknown>)) {
    if (val == null) continue;
    if (typeof val === "object") continue;
    clean[key] = String(val);
  }
  return clean;
}

function convertOrderedChildren(items: unknown): XamlNode[] {
  if (!Array.isArray(items)) return [];
  const out: XamlNode[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const entry = item as OrderedEntry;
    for (const [key, value] of Object.entries(entry)) {
      if (key === ":@") continue;
      try {
        out.push(...convertOrderedNode(key, value, attrsFromOrdered(entry)));
      } catch {
        if (process.env.NODE_ENV === "development") {
          console.debug("[custom-home] skip broken ordered node", key);
        }
      }
    }
  }
  return out;
}

function convertOrderedNode(
  tag: string,
  value: unknown,
  attrs: XamlAttrMap = {},
): XamlNode[] {
  const local = localTagName(tag);

  if (tag === "#text" || tag === "#cdata") {
    const text = String(value ?? "");
    if (!text) return [];
    return [
      {
        tag: "#text",
        attrs: {},
        children: [],
        text,
      },
    ];
  }

  if (value == null) {
    return [{ tag: local, attrs, children: [] }];
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return [
      {
        tag: local,
        attrs,
        children: [],
        text: String(value),
      },
    ];
  }

  if (!Array.isArray(value)) {
    return [{ tag: local, attrs, children: [] }];
  }

  // Merge nested :@ attribute objects that appear as children into attrs.
  let mergedAttrs = { ...attrs };
  const childItems: unknown[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      childItems.push(item);
      continue;
    }
    const entry = item as OrderedEntry;
    if (entry[":@"] && Object.keys(entry).length === 1) {
      mergedAttrs = { ...mergedAttrs, ...attrsFromOrdered(entry) };
      continue;
    }
    childItems.push(item);
  }

  const children = convertOrderedChildren(childItems);

  // Collapse pure-text element: single #text child → node.text
  if (children.length === 1 && children[0]?.tag === "#text") {
    return [
      {
        tag: local,
        attrs: mergedAttrs,
        children: [],
        text: children[0].text,
      },
    ];
  }

  // Keep #text siblings as children for mixed content paragraphs.
  return [
    {
      tag: local,
      attrs: mergedAttrs,
      children,
      text: undefined,
    },
  ];
}

function convertOrderedRoot(parsed: unknown): XamlNode[] {
  if (!Array.isArray(parsed)) return [];
  // Expect [{ OpenXCustomHomeRoot: [ ...children ], ":@"?: {} }]
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const entry = item as OrderedEntry;
    if (entry.OpenXCustomHomeRoot != null) {
      return convertOrderedChildren(entry.OpenXCustomHomeRoot);
    }
  }
  // Fallback: treat top-level ordered entries as nodes.
  return convertOrderedChildren(parsed);
}

export function parseCustomHomeXaml(xml: string): XamlNode[] {
  const wrapped = ensureSingleRoot(xml);
  try {
    const parsed = PARSER.parse(wrapped);
    return convertOrderedRoot(parsed);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse Custom.xaml: ${message}`);
  }
}

export function isWhitelistedXamlTag(tag: string): boolean {
  const name = localTagName(tag).toLowerCase();
  return WHITELIST.has(name);
}

/** Tags we know how to render with dedicated UI (others soft-pass children / empty). */
const WHITELIST = new Set(
  [
    "StackPanel",
    "Grid",
    "TextBlock",
    "Image",
    "MyCard",
    "MyHint",
    "MyButton",
    "MyTextButton",
    "MyListItem",
    "MyImage",
    "MyIconButton",
    "MyIconTextButton",
    "ColumnDefinition",
    "RowDefinition",
    "Grid.ColumnDefinitions",
    "Grid.RowDefinitions",
    "CustomEventService.Events",
    "CustomEventCollection",
    "CustomEvent",
    // Soft layout shells
    "ScrollViewer",
    "Border",
    "DockPanel",
    "WrapPanel",
    "Canvas",
    "MyLoading",
    "ContentControl",
    // FlowDocument rich text
    "FlowDocumentScrollViewer",
    "FlowDocument",
    "Paragraph",
    "Bold",
    "Underline",
    "Italic",
    "Run",
    "LineBreak",
    "Hyperlink",
    "Span",
    "List",
    "ListItem",
    "TextBox",
    "BlockUIContainer",
    "#text",
  ].map((t) => t.toLowerCase()),
);
