"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { useI18n, type TranslationKey } from "@/components/i18n/use-i18n";
import { formatDuration } from "@/components/launch/launch-analyzer";
import { fadeSlideUp } from "@/lib/motion";
import { navigateBackWithMainTransition } from "@/lib/main-navigation-transition";
import { isTauriRuntime } from "@/lib/tauri-runtime";
import { useCornerNotice } from "@/components/global/corner-notice";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { LaunchFullReportDialog } from "@/components/launch/launch-full-report-dialog";
import type { GameLaunchReportDetail, GameLaunchReportSummary } from "@/types";

export const LOG_LIBRARY_PATH = "/log-library";

const LOG_LIBRARY_OPEN_EVENT = "oxl:open-log-library-report";

let pendingLogLibraryReport: string | null = null;

/** Queue a report to auto-open in the log library (mount or already open). */
export function setPendingLogLibraryReport(fileName: string | null) {
  pendingLogLibraryReport = fileName;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOG_LIBRARY_OPEN_EVENT));
  }
}

function takePendingLogLibraryReport(): string | null {
  const next = pendingLogLibraryReport;
  pendingLogLibraryReport = null;
  return next;
}

const STATUS_KEYS: Record<string, TranslationKey> = {
  crashed: "launch.report.statusCrashed",
  normal: "launch.report.statusNormal",
  terminated: "launch.report.statusTerminated",
  running: "launch.report.statusRunning",
};

function statusBadgeClass(status: string): string {
  switch (status) {
    case "crashed":
      return "bg-destructive/10 text-destructive border-destructive/20";
    case "terminated":
      return "bg-muted text-muted-foreground";
    case "normal":
      return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
    default:
      return "bg-primary/10 text-primary";
  }
}

function formatStartedAt(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString();
}

export function LogLibraryPanel() {
  const { t } = useI18n();
  const router = useRouter();
  const { pushNotice } = useCornerNotice();
  const [items, setItems] = useState<GameLaunchReportSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [detail, setDetail] = useState<GameLaunchReportDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [exportingFile, setExportingFile] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadReports = useCallback(async () => {
    if (!isTauriRuntime()) {
      setItems([]);
      return;
    }
    try {
      setLoading(true);
      const list = await invoke<GameLaunchReportSummary[]>("list_game_launch_reports");
      setItems(list);
    } catch (error) {
      console.error("Failed to list game launch reports:", error);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.displayName.toLowerCase().includes(q) ||
        item.fileName.toLowerCase().includes(q) ||
        item.status.toLowerCase().includes(q),
    );
  }, [items, searchQuery]);

  const handleOpen = useCallback(async (fileName: string) => {
    if (!isTauriRuntime()) return;
    setDetailLoading(true);
    setDetailOpen(true);
    try {
      const report = await invoke<GameLaunchReportDetail>("get_game_launch_report", {
        fileName,
      });
      setDetail(report);
    } catch (error) {
      console.error("Failed to load report:", error);
      setDetail(null);
      setDetailOpen(false);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    const tryOpenPending = () => {
      const pending = takePendingLogLibraryReport();
      if (pending) void handleOpen(pending);
    };
    tryOpenPending();
    window.addEventListener(LOG_LIBRARY_OPEN_EVENT, tryOpenPending);
    return () => window.removeEventListener(LOG_LIBRARY_OPEN_EVENT, tryOpenPending);
  }, [handleOpen]);

  const handleExport = async (e: React.MouseEvent, fileName: string) => {
    e.stopPropagation();
    if (!isTauriRuntime()) return;
    try {
      setExportingFile(fileName);
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dest = await save({
        defaultPath: fileName,
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      });
      if (!dest) return;
      await invoke<string>("export_game_launch_report", {
        fileName,
        destPath: dest,
      });
      pushNotice({
        variant: "success",
        message: t("launch.report.exportSuccess"),
      });
    } catch (error) {
      console.error("Export game launch report failed:", error);
      pushNotice({
        variant: "error",
        message: t("launch.report.exportFailed"),
      });
    } finally {
      setExportingFile(null);
    }
  };

  const handleAskDelete = (e: React.MouseEvent, fileName: string) => {
    e.stopPropagation();
    setDeleteTarget(fileName);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !isTauriRuntime()) return;
    setDeleting(true);
    try {
      await invoke("delete_game_launch_report", { fileName: deleteTarget });
      setItems((prev) => prev.filter((item) => item.fileName !== deleteTarget));
      if (detail?.meta.fileName === deleteTarget) {
        setDetail(null);
        setDetailOpen(false);
      }
      setDeleteTarget(null);
      pushNotice({
        variant: "success",
        message: t("launch.logLibrary.deleteSuccess"),
      });
    } catch (error) {
      console.error("Delete game launch report failed:", error);
      pushNotice({
        variant: "error",
        message: t("launch.logLibrary.deleteFailed"),
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-4 overflow-hidden p-4">
      <motion.div
        variants={fadeSlideUp}
        initial="initial"
        animate="animate"
        className="flex shrink-0 items-center gap-3"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          onClick={() => navigateBackWithMainTransition(router)}
          aria-label={t("common.back")}
          title={t("common.back")}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <div className="flex size-9 items-center justify-center rounded-xl bg-primary/10">
          <FileText className="size-5 text-primary" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold leading-none">
            {t("launch.logLibrary.title")}
          </h1>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {t("launch.logLibrary.subtitle")}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          onClick={() => void loadReports()}
          disabled={loading}
          title={t("common.refresh")}
          aria-label={t("common.refresh")}
        >
          {loading ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <RefreshCw className="size-3.5" />
          )}
        </Button>
      </motion.div>

      <motion.div
        variants={fadeSlideUp}
        initial="initial"
        animate="animate"
        transition={{ delay: 0.05 }}
        className="relative shrink-0"
      >
        <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          placeholder={t("launch.logLibrary.search")}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-9 text-xs"
        />
      </motion.div>

      <motion.div
        variants={fadeSlideUp}
        initial="initial"
        animate="animate"
        transition={{ delay: 0.08 }}
        className="min-h-0 flex-1 space-y-1 overflow-y-auto overflow-x-hidden"
      >
        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <FileText className="mb-3 size-10 text-muted-foreground/40" />
            <p className="mb-1 text-sm text-muted-foreground">
              {searchQuery
                ? t("launch.logLibrary.noMatches")
                : t("launch.logLibrary.empty")}
            </p>
          </div>
        ) : (
          filtered.map((item) => (
            <motion.div
              key={item.fileName}
              className={cn(
                "group flex w-full items-center gap-2 rounded-lg p-3 transition-colors",
                "hover:bg-accent/50",
              )}
              whileHover={{ scale: 1.005 }}
            >
              <button
                type="button"
                onClick={() => void handleOpen(item.fileName)}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/60">
                  <FileText className="size-4 text-muted-foreground" />
                </div>
                <div className="min-w-0 flex-1 overflow-hidden">
                  <div className="truncate text-sm font-medium">{item.displayName}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="text-[11px] font-mono text-muted-foreground/80">
                      {formatStartedAt(item.startedAt)}
                    </span>
                    <Badge
                      variant="outline"
                      className={cn(
                        "text-[10px] px-1.5 py-0 h-4",
                        statusBadgeClass(item.status),
                      )}
                    >
                      {t(STATUS_KEYS[item.status] ?? "launch.report.statusIdle")}
                    </Badge>
                    <span className="text-[11px] font-mono">
                      {formatDuration(item.durationMs)}
                    </span>
                    {item.exitCode != null && (
                      <span className="text-[11px] font-mono">
                        exit {item.exitCode}
                      </span>
                    )}
                  </div>
                </div>
              </button>

              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label={t("launch.logLibrary.export")}
                  title={t("launch.logLibrary.export")}
                  disabled={exportingFile === item.fileName || deleting}
                  onClick={(e) => void handleExport(e, item.fileName)}
                >
                  {exportingFile === item.fileName ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Download className="size-4" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 text-destructive hover:text-destructive"
                  aria-label={t("launch.logLibrary.delete")}
                  title={t("launch.logLibrary.delete")}
                  disabled={deleting}
                  onClick={(e) => handleAskDelete(e, item.fileName)}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </motion.div>
          ))
        )}
      </motion.div>

      <LaunchFullReportDialog
        open={detailOpen && !detailLoading}
        onOpenChange={(open) => {
          setDetailOpen(open);
          if (!open) setDetail(null);
        }}
        detail={detail}
      />

      <ConfirmDialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
        title={t("launch.logLibrary.deleteConfirmTitle")}
        lockDismiss={deleting}
        actions={[
          {
            label: t("common.cancel"),
            variant: "outline",
            disabled: deleting,
            onClick: () => setDeleteTarget(null),
          },
          {
            label: t("launch.logLibrary.delete"),
            variant: "destructive",
            loading: deleting,
            onClick: () => void handleConfirmDelete(),
          },
        ]}
      >
        {t("launch.logLibrary.deleteConfirmDescription")}
      </ConfirmDialog>

      {detailOpen && detailLoading && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/40">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      )}
    </div>
  );
}
