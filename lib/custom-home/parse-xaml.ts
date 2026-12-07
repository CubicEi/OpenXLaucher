import { XMLParser } from "fast-xml-parser";
import type { XamlAttrMap, XamlNode } from "@/lib/custom-home/types";

const PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  allowBooleanAttributes: true,
  trimValues: false,
  commentPropName: false,
  processEntities: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  // Lenient: keep text nodes; do not abort on uncommon structures.
  isArray: (_name, _jpath, _isLeafNode, isAttribute) => !isAttribute,
});

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Strip common XAML noise that can break strict XML (unpaired ampersands in text are rare). */
function sanitizeXamlFragment(xml: string): string {
  return stripBom(xml)
    .replace(/\r\n/g, "\n")
    // Drop XML namespace declarations that are noise for our AST (keep local names).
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

function convertNode(tag: string, value: unknown): XamlNode[] {
  if (value == null) return [];

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return [
      {
        tag: localTagName(tag),
        attrs: {},
        children: [],
        text: String(value),
      },
    ];
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => convertNode(tag, item));
  }

  if (typeof value !== "object") return [];

  const record = value as Record<string, unknown>;
  const children: XamlNode[] = [];
  let text: string | undefined;

  for (const [childKey, childValue] of Object.entries(record)) {
    if (childKey === "#text" || childKey === "#cdata") {
      const chunk = String(childValue ?? "");
      text = text ? `${text}${chunk}` : chunk;
      continue;
    }
    // Skip attribute-like object values that slipped through.
    if (childValue != null && typeof childValue === "object") {
      try {
        children.push(...convertNode(childKey, childValue));
      } catch {
        // Soft-load: skip a broken subtree, keep siblings.
        if (process.env.NODE_ENV === "development") {
          console.debug("[custom-home] skip broken node", childKey);
        }
      }
    }
  }

  const cleanAttrs: XamlAttrMap = {};
  for (const [key, val] of Object.entries(record)) {
    if (key === "#text" || key === "#cdata") continue;
    if (val != null && typeof val === "object") continue;
    if (val == null) continue;
    cleanAttrs[key] = String(val);
  }

  return [
    {
      tag: localTagName(tag),
      attrs: cleanAttrs,
      children,
      text: text?.trim() ? text : undefined,
    },
  ];
}

function convertRoot(parsed: unknown): XamlNode[] {
  if (!parsed || typeof parsed !== "object") return [];
  const root = parsed as Record<string, unknown>;
  const wrapped = root.OpenXCustomHomeRoot;
  if (wrapped == null) {
    return Object.entries(root).flatMap(([tag, value]) => convertNode(tag, value));
  }
  if (typeof wrapped !== "object" || wrapped == null) return [];
  if (Array.isArray(wrapped)) {
    return wrapped.flatMap((item, index) => convertNode(`Item${index}`, item));
  }
  return Object.entries(wrapped as Record<string, unknown>).flatMap(([tag, value]) =>
    convertNode(tag, value),
  );
}

export function parseCustomHomeXaml(xml: string): XamlNode[] {
  const wrapped = ensureSingleRoot(xml);
  try {
    const parsed = PARSER.parse(wrapped);
    return convertRoot(parsed);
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
  ].map((t) => t.toLowerCase()),
);
