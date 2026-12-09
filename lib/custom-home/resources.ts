import type { XamlAttrMap, XamlNode } from "@/lib/custom-home/types";

/** PCL ResourceDictionary subset: keyed Styles (Setter map) + String SVG/text. */
export type XamlResourceBag = {
  styles: Record<string, XamlAttrMap>;
  /** Implicit `Style TargetType="List"` etc. (no x:Key), keyed by local type name lowercased. */
  targetStyles: Record<string, XamlAttrMap>;
  strings: Record<string, string>;
};

const EMPTY_RESOURCES: XamlResourceBag = {
  styles: {},
  targetStyles: {},
  strings: {},
};

function resourceKey(attrs: XamlAttrMap): string | undefined {
  const key = attrs["x:Key"] ?? attrs.Key;
  return key?.trim() || undefined;
}

/** `List` | `local:MyCard` | `{x:Type Paragraph}` → local type name. */
export function parseStyleTargetType(raw: string | undefined): string | null {
  if (!raw) return null;
  let name = raw.trim();
  const typed = name.match(/\{x:Type\s+([^}]+)\}/i);
  if (typed?.[1]) name = typed[1].trim();
  if (name.includes(":")) name = name.slice(name.lastIndexOf(":") + 1);
  return name.trim() || null;
}

function collectStyleSetters(styleNode: XamlNode): XamlAttrMap {
  const setters: XamlAttrMap = {};
  for (const setter of styleNode.children) {
    if (setter.tag.toLowerCase() !== "setter") continue;
    const prop = setter.attrs.Property?.trim();
    const value = setter.attrs.Value;
    if (prop && value != null) setters[prop] = value;
  }
  return setters;
}

function isResourcesContainer(tag: string): boolean {
  const t = tag.toLowerCase();
  return (
    t === "resources" ||
    t.endsWith(".resources") ||
    t === "resourcedictionary"
  );
}

function collectFromResourcesNode(
  node: XamlNode,
  bag: XamlResourceBag,
): void {
  for (const child of node.children) {
    const tag = child.tag.toLowerCase();
    const key = resourceKey(child.attrs);

    if (tag === "style") {
      const setters = collectStyleSetters(child);
      if (key) {
        bag.styles[key] = setters;
      } else {
        const target = parseStyleTargetType(child.attrs.TargetType);
        if (target) bag.targetStyles[target.toLowerCase()] = setters;
      }
      continue;
    }

    if (!key) {
      if (isResourcesContainer(child.tag) || tag === "resourcedictionary") {
        collectFromResourcesNode(child, bag);
      }
      continue;
    }

    if (tag === "string" || tag === "sys:string") {
      const text = (child.text ?? nodeTextDeep(child)).trim();
      if (text) bag.strings[key] = text.replace(/\s+/g, " ").trim();
    }
  }
}

function nodeTextDeep(node: XamlNode): string {
  if (node.text) return node.text;
  return node.children.map(nodeTextDeep).join("");
}

/** Walk tree and harvest Style / String resources (typically under *.Resources). */
export function collectXamlResources(nodes: XamlNode[]): XamlResourceBag {
  const bag: XamlResourceBag = { styles: {}, targetStyles: {}, strings: {} };

  const walk = (list: XamlNode[]) => {
    for (const node of list) {
      if (isResourcesContainer(node.tag)) {
        collectFromResourcesNode(node, bag);
      }
      if (node.children.length) walk(node.children);
    }
  };
  walk(nodes);
  return bag;
}

const STATIC_RESOURCE_RE = /^\{StaticResource\s+([^}]+)\}$/i;

export function parseStaticResourceKey(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().match(STATIC_RESOURCE_RE);
  return m?.[1]?.trim() || null;
}

/** Resolve `{StaticResource Key}` against string/style tables; leave other values as-is. */
export function resolveStaticResourceValue(
  raw: string | undefined,
  resources: XamlResourceBag,
): string | undefined {
  if (raw == null) return undefined;
  const key = parseStaticResourceKey(raw);
  if (!key) return raw;
  if (resources.strings[key] != null) return resources.strings[key];
  // Style used as value is uncommon; ignore.
  return undefined;
}

/**
 * Cascade: TargetType style → keyed Style → local attrs (local wins).
 * Existing element attributes win over style setters.
 */
export function applyStyleResource(
  attrs: XamlAttrMap,
  resources: XamlResourceBag,
  tag?: string,
): XamlAttrMap {
  const local: XamlAttrMap = { ...attrs };
  const styleRef = local.Style;
  const key = parseStaticResourceKey(styleRef);
  delete local.Style;

  let merged: XamlAttrMap = {};
  if (tag) {
    const targetName = tag.includes(":")
      ? tag.slice(tag.lastIndexOf(":") + 1)
      : tag;
    const target = resources.targetStyles[targetName.toLowerCase()];
    if (target) merged = { ...target };
  }
  if (key) {
    const setters = resources.styles[key];
    if (setters) merged = { ...merged, ...setters };
  }
  return { ...merged, ...local };
}

/** Apply style merge + resolve StaticResource on common attr values (Logo, etc.). */
export function resolveNodeAttrs(
  attrs: XamlAttrMap,
  resources: XamlResourceBag = EMPTY_RESOURCES,
  tag?: string,
): XamlAttrMap {
  const withStyle = applyStyleResource(attrs, resources, tag);
  const next: XamlAttrMap = { ...withStyle };
  for (const [k, v] of Object.entries(withStyle)) {
    const resolved = resolveStaticResourceValue(v, resources);
    if (resolved != null) next[k] = resolved;
    else if (parseStaticResourceKey(v)) delete next[k];
  }
  return next;
}

export function emptyXamlResources(): XamlResourceBag {
  return { styles: {}, targetStyles: {}, strings: {} };
}
