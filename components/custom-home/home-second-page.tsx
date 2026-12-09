"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays, ExternalLink, Globe, Loader2, RefreshCw } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { AsideLatestNews } from "@/components/custom-home/aside-latest-news";
import { HomeMonthCalendar } from "@/components/custom-home/home-month-calendar";
import { MinecraftNewsPanel } from "@/components/custom-home/minecraft-news-panel";
import { XamlRenderer } from "@/components/custom-home/xaml-renderer";
import { useOptionalIndependentPage } from "@/components/custom-home/independent-page";
import {
  customHomeImageBaseDir,
  useCustomHomeContent,
} from "@/components/custom-home/use-custom-home-content";
import { useAccountContext } from "@/components/accounts/account-provider";
import { useCornerNotice } from "@/components/global/corner-notice";
import { useI18n } from "@/components/i18n/use-i18n";
import { useLaunchContext } from "@/components/launch/launch-provider";
import { useDownloadManager } from "@/components/download/download-provider";
import {
  DEFAULT_SETTINGS,
  useSettings,
} from "@/components/settings/settings-provider";
import {
  buildServerJoinGameArgs,
  mapPclPageToRoute,
  splitEventData,
  SUPPORTED_EVENT_TYPES,
  type CustomHomeEvent,
} from "@/lib/custom-home/events";
import {
  homepageValueSet,
  openExternalUrl,
} from "@/lib/custom-home/api";
import { DEFAULT_PCL_VERSION } from "@/lib/custom-home/replace-tags";
import { navigateWithMainTransition } from "@/lib/main-navigation-transition";
import { cn } from "@/lib/utils";

type MemoryOptimizationReport = {
  freed_mb?: number;
  freedMb?: number;
};

const MINECRAFT_OFFICIAL = "https://www.minecraft.net";
const WIKI_ZH = "https://zh.minecraft.wiki";
const WIKI_EN = "https://minecraft.fandom.com/wiki/Minecraft_Wiki";

function isSilentFlag(raw: string | undefined): boolean {
  const v = (raw ?? "").trim();
  if (!v) return false;
  if (v === "-" || v === "1" || /^true$/i.test(v) || /^silent$/i.test(v)) return true;
  return false;
}

export function HomeSecondPage({ className }: { className?: string }) {
  const router = useRouter();
  const { settings } = useSettings();
  const { language, t } = useI18n();
  const { selectedProfile } = useAccountContext();
  const { config, launchGame, updateConfig } = useLaunchContext();
  const { pushNotice } = useCornerNotice();
  const { startCustomDownload } = useDownloadManager();
  const customHome =
    settings.appearance.customHome ?? DEFAULT_SETTINGS.appearance.customHome;
  const independentPage = useOptionalIndependentPage();
  const [refreshToken, setRefreshToken] = useState(0);
  const [popup, setPopup] = useState<{ title: string; body: string } | null>(null);
  const [pendingOpenFile, setPendingOpenFile] = useState<string | null>(null);
  const [pendingCommand, setPendingCommand] = useState<string | null>(null);

  const replaceCtx = useMemo(
    () => ({
      user: selectedProfile?.name ?? "",
      name: selectedProfile?.name ?? config.versionName ?? "",
      path: config.minecraftPath ?? "",
      minecraft: config.minecraftPath ?? "",
      pclVersion: DEFAULT_PCL_VERSION,
      setup: {
        language: language ?? "",
        version: config.versionName ?? "",
        minecraft: config.minecraftPath ?? "",
        java: config.javaPath ?? "",
      },
    }),
    [
      config.javaPath,
      config.minecraftPath,
      config.versionName,
      language,
      selectedProfile?.name,
    ],
  );

  const { state } = useCustomHomeContent(customHome, replaceCtx, refreshToken);

  const imageBaseDir = useMemo(() => {
    if (customHome.source !== "local") return undefined;
    return customHomeImageBaseDir(customHome.localPath);
  }, [customHome.localPath, customHome.source]);

  // 静态导出预渲染的是构建时日期：必须挂载后再算，否则水合失败会让 React 重建 <html>，清掉主题色/背景内联样式
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const todayLabel = useMemo(() => {
    if (!mounted) return null;
    return new Date().toLocaleDateString(language, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  }, [mounted, language]);

  const wikiUrl = language === "zh-CN" ? WIKI_ZH : WIKI_EN;

  const openShortcut = async (url: string) => {
    try {
      await openExternalUrl(url);
    } catch (e) {
      pushNotice({
        message: `${t("home.customHome.openLinkFailed")}: ${
          e instanceof Error ? e.message : String(e)
        }`,
        variant: "error",
      });
    }
  };

  const requestRefresh = useCallback(() => {
    setRefreshToken((n) => n + 1);
  }, []);

  const resolveDownloadDirectory = useCallback(async (): Promise<string | null> => {
    try {
      const prefs = await invoke<{ customDownloadDirectory?: string | null }>(
        "get_download_prefs",
      );
      if (prefs.customDownloadDirectory?.trim()) {
        return prefs.customDownloadDirectory.trim();
      }
    } catch {
      /* ignore */
    }
    try {
      const mod = await import("@tauri-apps/plugin-dialog");
      const result = await mod.open({
        directory: true,
        multiple: false,
        title: t("home.customHome.pickDownloadDir"),
      });
      if (typeof result === "string" && result.trim()) {
        const dir = result.trim();
        try {
          await invoke("set_custom_download_directory", { directory: dir });
        } catch {
          /* ignore persist failure */
        }
        return dir;
      }
    } catch {
      /* cancelled */
    }
    return null;
  }, [t]);

  const dispatchEvents = useCallback(
    async (events: CustomHomeEvent[]) => {
      for (const event of events) {
        const type = event.type.trim();
        const data = event.data ?? "";

        if (!SUPPORTED_EVENT_TYPES.has(type)) {
          // Soft-load: unrecognized events are silent (dev log only).
          if (process.env.NODE_ENV === "development") {
            console.debug("[custom-home] skip event", type, data);
          }
          continue;
        }

        switch (type) {
          case "打开网页": {
            const url = data.trim();
            if (!url) break;
            try {
              await openExternalUrl(url);
            } catch (e) {
              pushNotice({
                message: `${t("home.customHome.openLinkFailed")}: ${
                  e instanceof Error ? e.message : String(e)
                }`,
                variant: "error",
              });
            }
            break;
          }
          case "弹出提示": {
            const [message, color] = splitEventData(data);
            const tone = (color ?? "").toLowerCase();
            pushNotice({
              message: message || t("home.customHome.hint"),
              variant: tone === "red" ? "error" : tone === "green" ? "success" : "info",
            });
            break;
          }
          case "弹出窗口": {
            const [title, body] = splitEventData(data);
            setPopup({
              title: title || t("home.customHome.popupTitle"),
              body: (body ?? "").replace(/\\n/g, "\n"),
            });
            break;
          }
          case "复制文本": {
            try {
              await navigator.clipboard.writeText(data);
              pushNotice({
                message: t("home.customHome.copied"),
                variant: "success",
              });
            } catch {
              pushNotice({
                message: t("home.customHome.copyFailed"),
                variant: "error",
              });
            }
            break;
          }
          case "启动游戏": {
            const [versionRaw, server] = splitEventData(data);
            const version = (versionRaw ?? "").trim();
            const serverTrim = (server ?? "").trim();
            const extraGameArgs = serverTrim
              ? buildServerJoinGameArgs(
                  serverTrim,
                  version && version !== "\\current" ? version : config.minecraftVersion,
                )
              : undefined;

            try {
              if (!version || version === "\\current") {
                await launchGame(extraGameArgs?.length ? { extraGameArgs } : undefined);
              } else {
                updateConfig({ versionName: version, loadName: version });
                await launchGame({
                  versionName: version,
                  loadName: version,
                  ...(extraGameArgs?.length ? { extraGameArgs } : null),
                });
              }
              if (serverTrim) {
                pushNotice({
                  message: t("home.customHome.serverJoinStarted", { server: serverTrim }),
                  variant: "info",
                });
              }
            } catch (e) {
              pushNotice({
                message: `${t("home.customHome.launchFailed")}: ${
                  e instanceof Error ? e.message : String(e)
                }`,
                variant: "error",
              });
            }
            break;
          }
          case "打开文件": {
            const path = data.trim();
            if (!path) break;
            setPendingOpenFile(path);
            break;
          }
          case "执行命令": {
            const cmd = data.trim();
            if (!cmd) break;
            setPendingCommand(cmd);
            break;
          }
          case "下载文件": {
            const [url, fileName] = splitEventData(data);
            if (!url?.trim()) break;
            try {
              const directory = await resolveDownloadDirectory();
              if (!directory) {
                pushNotice({
                  message: t("home.customHome.downloadDirRequired"),
                  variant: "info",
                });
                break;
              }
              await startCustomDownload({
                url: url.trim(),
                directory,
                fileName: fileName?.trim() ? fileName.trim() : null,
                label: t("home.customHome.downloadLabel"),
              });
              pushNotice({
                message: t("home.customHome.downloadStarted"),
                variant: "success",
              });
            } catch (e) {
              pushNotice({
                message: `${t("home.customHome.downloadFailed")}: ${
                  e instanceof Error ? e.message : String(e)
                }`,
                variant: "error",
              });
            }
            break;
          }
          case "修改变量":
          case "写入变量": {
            const [name, value, silentRaw] = splitEventData(data);
            const varName = (name ?? "").trim();
            if (!varName) break;
            try {
              await homepageValueSet(varName, value ?? "");
              if (!isSilentFlag(silentRaw)) {
                pushNotice({
                  message: t("home.customHome.variableSaved", { name: varName }),
                  variant: "success",
                });
              }
            } catch (e) {
              pushNotice({
                message: `${t("home.customHome.variableSaveFailed")}: ${
                  e instanceof Error ? e.message : String(e)
                }`,
                variant: "error",
              });
            }
            break;
          }
          case "内存优化": {
            try {
              const report = await invoke<MemoryOptimizationReport>("optimize_memory_usage");
              pushNotice({
                message: t("home.customHome.memoryOptimized", {
                  freed: String(report.freed_mb ?? report.freedMb ?? 0),
                }),
                variant: "success",
              });
            } catch (e) {
              pushNotice({
                message: `${t("home.customHome.memoryOptimizeFailed")}: ${
                  e instanceof Error ? e.message : String(e)
                }`,
                variant: "error",
              });
            }
            break;
          }
          case "刷新主页":
          case "刷新页面": {
            const silent = Boolean(data.trim());
            requestRefresh();
            if (!silent) {
              pushNotice({
                message: t("home.customHome.refreshed"),
                variant: "success",
              });
            }
            break;
          }
          case "切换页面": {
            const [pageType, pageSub] = splitEventData(data);
            const route = mapPclPageToRoute(pageType ?? "", pageSub);
            if (!route) {
              if (process.env.NODE_ENV === "development") {
                console.debug("[custom-home] unknown page", data);
              }
              break;
            }
            navigateWithMainTransition(router, route);
            break;
          }
          case "打开帮助":
          case "独立页面": {
            const target = data.trim();
            if (!target) break;
            if (!independentPage) {
              if (process.env.NODE_ENV === "development") {
                console.debug("[custom-home] independent page host missing");
              }
              break;
            }
            try {
              await independentPage.openHelp(target, replaceCtx);
            } catch (e) {
              pushNotice({
                message: `${t("home.customHome.independentLoadFailed")}: ${
                  e instanceof Error ? e.message : String(e)
                }`,
                variant: "error",
              });
            }
            break;
          }
          default:
            break;
        }
      }
    },
    [
      config.minecraftVersion,
      independentPage,
      launchGame,
      pushNotice,
      replaceCtx,
      requestRefresh,
      resolveDownloadDirectory,
      router,
      startCustomDownload,
      t,
      updateConfig,
    ],
  );

  useEffect(() => {
    if (!independentPage) return;
    independentPage.setEventDispatcher(dispatchEvents);
    return () => independentPage.setEventDispatcher(null);
  }, [dispatchEvents, independentPage]);

  const confirmOpenFile = async () => {
    const path = pendingOpenFile;
    setPendingOpenFile(null);
    if (!path) return;
    try {
      try {
        await invoke("vm_open_path", { path });
      } catch {
        await openExternalUrl(path);
      }
    } catch (e) {
      pushNotice({
        message: `${t("home.customHome.openFileFailed")}: ${
          e instanceof Error ? e.message : String(e)
        }`,
        variant: "error",
      });
    }
  };

  const confirmRunCommand = async () => {
    const cmd = pendingCommand;
    setPendingCommand(null);
    if (!cmd) return;
    try {
      // After explicit confirm: open via system handler (URL / path / app name).
      await openExternalUrl(cmd);
    } catch (e) {
      pushNotice({
        message: `${t("home.customHome.commandFailed")}: ${
          e instanceof Error ? e.message : String(e)
        }`,
        variant: "error",
      });
    }
  };

  const showXaml = customHome.source !== "none";
  const hideSideColumn = Boolean(independentPage?.isOpen);

  return (
    <section
      className={cn(
        "grid min-h-full grid-cols-1 gap-4 p-4 md:h-full md:min-h-0 md:gap-5 md:overflow-hidden md:p-5",
        hideSideColumn
          ? "md:grid-cols-1"
          : "md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]",
        className,
      )}
    >
      {!hideSideColumn ? (
      <aside className="flex flex-col gap-4 rounded-2xl border border-border/70 bg-card/40 p-4 backdrop-blur-sm md:h-full md:min-h-0 md:overflow-hidden">
        <div className="flex shrink-0 items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <CalendarDays className="size-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground">
              {t("home.customHome.today")}
            </p>
            <p className="mt-1 text-lg font-semibold leading-snug tracking-tight">
              {todayLabel ?? "\u00a0"}
            </p>
          </div>
        </div>

        <HomeMonthCalendar className="shrink-0" />

        <div className="shrink-0 space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            {t("home.customHome.shortcuts")}
          </p>
          <Button
            type="button"
            variant="outline"
            className="h-9 w-full justify-start gap-2"
            onClick={() => void openShortcut(MINECRAFT_OFFICIAL)}
          >
            <Globe className="size-4" />
            {t("home.customHome.officialSite")}
            <ExternalLink className="ml-auto size-3.5 opacity-60" />
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-9 w-full justify-start gap-2"
            onClick={() => void openShortcut(wikiUrl)}
          >
            <Globe className="size-4" />
            {t("home.customHome.wiki")}
            <ExternalLink className="ml-auto size-3.5 opacity-60" />
          </Button>
        </div>

        {customHome.source !== "none" ? (
          <AsideLatestNews refreshToken={refreshToken} />
        ) : (
          <div className="min-h-0 flex-1" aria-hidden="true" />
        )}
      </aside>
      ) : null}

      <div className="flex min-h-0 flex-col rounded-2xl border border-border/70 bg-card/40 p-4 backdrop-blur-sm md:h-full md:overflow-hidden">
        {showXaml ? (
          <>
            <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{t("home.customHome.panelTitle")}</h2>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => requestRefresh()}
              >
                <RefreshCw className="size-3.5" />
                {t("home.customHome.refresh")}
              </Button>
            </div>
            {state.status === "loading" || state.status === "idle" ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                {t("home.customHome.loadingXaml")}
              </div>
            ) : state.status === "error" ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                <p className="max-w-md text-sm text-destructive">
                  {t("home.customHome.loadXamlFailed")}
                </p>
                <p className="max-w-md text-xs text-muted-foreground">{state.message}</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => requestRefresh()}>
                    {t("home.customHome.retry")}
                  </Button>
                </div>
                <div className="mt-4 w-full max-w-xl border-t border-border pt-4">
                  <MinecraftNewsPanel refreshToken={refreshToken} />
                </div>
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-1 pt-1">
                <XamlRenderer
                  xaml={state.xaml}
                  onEvents={dispatchEvents}
                  imageBaseDir={imageBaseDir}
                />
              </div>
            )}
          </>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MinecraftNewsPanel refreshToken={refreshToken} />
          </div>
        )}
      </div>

      <ConfirmDialog
        open={popup != null}
        onOpenChange={(open) => {
          if (!open) setPopup(null);
        }}
        title={popup?.title ?? ""}
        actions={[
          {
            label: t("common.confirm"),
            variant: "primary",
            onClick: () => setPopup(null),
          },
        ]}
      >
        <p className="whitespace-pre-wrap text-sm text-muted-foreground">{popup?.body}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={pendingOpenFile != null}
        onOpenChange={(open) => {
          if (!open) setPendingOpenFile(null);
        }}
        title={t("home.customHome.openFileConfirmTitle")}
        actions={[
          {
            label: t("common.cancel"),
            variant: "outline",
            onClick: () => setPendingOpenFile(null),
          },
          {
            label: t("home.customHome.openFileConfirm"),
            variant: "primary",
            onClick: () => void confirmOpenFile(),
          },
        ]}
      >
        <p className="break-all text-sm text-muted-foreground">{pendingOpenFile}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={pendingCommand != null}
        onOpenChange={(open) => {
          if (!open) setPendingCommand(null);
        }}
        title={t("home.customHome.runCommandConfirmTitle")}
        actions={[
          {
            label: t("common.cancel"),
            variant: "outline",
            onClick: () => setPendingCommand(null),
          },
          {
            label: t("home.customHome.runCommandConfirm"),
            variant: "destructive",
            onClick: () => void confirmRunCommand(),
          },
        ]}
      >
        <p className="text-sm text-muted-foreground">{t("home.customHome.runCommandWarning")}</p>
        <p className="mt-2 break-all rounded-md bg-muted/60 px-2 py-1.5 font-mono text-xs">
          {pendingCommand}
        </p>
      </ConfirmDialog>
    </section>
  );
}
