/** Shared AST / API types for PCL Custom.xaml homepage pipeline. */

export type XamlAttrMap = Record<string, string>;

export interface XamlNode {
  tag: string;
  attrs: XamlAttrMap;
  children: XamlNode[];
  text?: string;
}

/** Matches `MinecraftNewsEntry` from `custom_home.rs` (serde camelCase). */
export interface MinecraftNewsEntry {
  title: string;
  text: string;
  image?: string | null;
  readMoreLink: string;
  date?: string | null;
  category?: string | null;
}

/** Matches `CustomHomeRemoteResult` from `custom_home.rs` (serde camelCase). */
export interface CustomHomeRemoteResult {
  xaml: string;
  version?: string | null;
  fromCache: boolean;
  versionUrl?: string;
  homepageUrl?: string;
  versionMissing?: boolean;
}

export interface CustomHomeLoadResult {
  xaml: string;
  fromCache?: boolean;
  version?: string | null;
}

export type CustomHomeEventHandler = (type: string, data: string) => void | Promise<void>;
