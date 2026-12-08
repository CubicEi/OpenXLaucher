import type { XamlAttrMap, XamlNode } from "@/lib/custom-home/types";

/** PCL ResourceDictionary subset: keyed Styles (Setter map) + String SVG/text. */
export type XamlResourceBag = {
  styles: Record<string, XamlAttrMap>;
  strings: Record<string, string>;
};

const EMPTY_RESOURCES: XamlResourceBag = { styles: {}, strings: {} };

function resourceKey(attrs: XamlAttrMap): string | undefined {
  const key = attrs["x:Key"] ?? attrs.Key;
  return key?.trim() || undefined;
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
    if (!key) {
      if (isResourcesContainer(child.tag) || tag === "resourcedictionary") {
        collectFromResourcesNode(child, bag);
      }
      continue;
    }

    if (tag === "style") {
      const setters: XamlAttrMap = {};
      for (const setter of child.children) {
        if (setter.tag.toLowerCase() !== "setter") continue;
        const prop = setter.attrs.Property?.trim();
        const value = setter.attrs.Value;
        if (prop && value != null) setters[prop] = value;
      }
      bag.styles[key] = setters;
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
  const bag: XamlResourceBag = { styles: {}, strings: {} };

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
 * Merge Style="{StaticResource Key}" setters into attrs.
 * Existing element attributes win over style setters.
 */
export function applyStyleResource(
  attrs: XamlAttrMap,
  resources: XamlResourceBag,
): XamlAttrMap {
  const styleRef = attrs.Style;
  const key = parseStaticResourceKey(styleRef);
  if (!key) return attrs;
  const setters = resources.styles[key];
  if (!setters) {
    const next = { ...attrs };
    delete next.Style;
    return next;
  }
  const merged: XamlAttrMap = { ...setters, ...attrs };
  delete merged.Style;
  return merged;
}

/** Apply style merge + resolve StaticResource on common attr values (Logo, etc.). */
export function resolveNodeAttrs(
  attrs: XamlAttrMap,
  resources: XamlResourceBag = EMPTY_RESOURCES,
): XamlAttrMap {
  const withStyle = applyStyleResource(attrs, resources);
  const next: XamlAttrMap = { ...withStyle };
  for (const [k, v] of Object.entries(withStyle)) {
    const resolved = resolveStaticResourceValue(v, resources);
    if (resolved != null) next[k] = resolved;
    else if (parseStaticResourceKey(v)) delete next[k];
  }
  return next;
}

export function emptyXamlResources(): XamlResourceBag {
  return { styles: {}, strings: {} };
}
