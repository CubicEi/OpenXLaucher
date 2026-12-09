"use client";

import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useI18n, type TranslationKey } from "@/components/i18n/use-i18n";
import { useCornerNotice } from "@/components/global/corner-notice";
import { formatDuration } from "@/components/launch/launch-analyzer";
import { isTauriRuntime } from "@/lib/tauri-runtime";
import {
  AlertTriangle,
  Boxes,
  Code,
  Download,
  FileWarning,
  Flag,
  Layers,
  Loader2,
  Package,
  Sparkles,
  Terminal,
  Timer,
} from "lucide-react";
import type { GameLaunchReportDetail } from "@/types";

const STATUS_KEYS: Record<string, TranslationKey> = {
  running: "launch.report.statusRunning",
  crashed: "launch.report.statusCrashed",
  normal: "launch.report.statusNormal",
  terminated: "launch.report.statusTerminated",
};

function tryParseJsonArray(text: string | null | undefined): unknown[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatStartedAt(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString();
}

type LaunchFullReportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: GameLaunchReportDetail | null;
};

export function LaunchFullReportDialog({
  open,
  onOpenChange,
  detail,
}: LaunchFullReportDialogProps) {
  const { t } = useI18n();
  const { pushNotice } = useCornerNotice();
  const [exporting, setExporting] = useState(false);

  const mods = useMemo(
    () => tryParseJsonArray(detail?.modsJson),
    [detail?.modsJson],
  );
  const resourcepacks = useMemo(
    () => tryParseJsonArray(detail?.resourcepacksJson),
    [detail?.resourcepacksJson],
  );
  const datapacks = useMemo(
    () => tryParseJsonArray(detail?.datapacksJson),
    [detail?.datapacksJson],
  );
  const shaderpacks = useMemo(
    () => tryParseJsonArray(detail?.shaderpacksJson),
    [detail?.shaderpacksJson],
  );

  if (!detail) return null;

  const statusKey = STATUS_KEYS[detail.meta.status] ?? "launch.report.statusIdle";
  const consoleLines = detail.consoleLog
    ? detail.consoleLog.split(/\r?\n/).filter((l) => l.length > 0)
    : [];

  const handleExportZip = async () => {
    if (!isTauriRuntime()) return;
    setExporting(true);
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dest = await save({
        defaultPath: detail.meta.fileName,
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      });
      if (!dest) return;
      await invoke<string>("export_game_launch_report", {
        fileName: detail.meta.fileName,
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
      setExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(90vh,56rem)] w-[min(100vw-2rem,64rem)] max-w-none flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="px-6 pt-6 pb-4 shrink-0">
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="flex min-w-0 items-center gap-2 text-base">
              <Terminal className="size-4 shrink-0 text-primary" />
              <span className="truncate">
                {detail.meta.displayName || t("launch.logLibrary.reportTitle")}
              </span>
            </DialogTitle>
            <div className="flex min-w-0 max-w-[55%] items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                className="h-8 shrink-0 px-2 text-xs"
                onClick={() => void handleExportZip()}
                disabled={exporting}
              >
                {exporting ? (
                  <Loader2 className="size-3.5 mr-1 animate-spin" />
                ) : (
                  <Download className="size-3.5 mr-1" />
                )}
                {exporting ? t("launch.report.exporting") : t("launch.report.exportZip")}
              </Button>
              <p className="min-w-0 truncate text-left text-xs text-muted-foreground font-mono">
                {detail.meta.fileName}
              </p>
            </div>
          </div>
        </DialogHeader>

        <div className="px-6 pt-4 pb-6 overflow-y-auto space-y-4 flex-1 min-h-0">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-1.5">
                  <Flag className="size-3.5 text-muted-foreground" />
                  {t("launch.report.finalStatus")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Badge variant="secondary" className="text-xs">
                  {t(statusKey)}
                </Badge>
              </CardContent>
            </Card>
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs">{t("launch.report.exitCode")}</CardTitle>
              </CardHeader>
              <CardContent>
                <span className="text-sm font-mono font-semibold tabular-nums">
                  {detail.meta.exitCode == null ? "—" : detail.meta.exitCode}
                </span>
              </CardContent>
            </Card>
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-1.5">
                  <Timer className="size-3.5 text-muted-foreground" />
                  {t("launch.report.totalDuration")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <span className="text-sm font-mono font-semibold tabular-nums">
                  {formatDuration(detail.meta.durationMs)}
                </span>
              </CardContent>
            </Card>
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs">{t("launch.logLibrary.startedAt")}</CardTitle>
              </CardHeader>
              <CardContent>
                <span className="text-[11px] font-mono">
                  {formatStartedAt(detail.meta.startedAt)}
                </span>
              </CardContent>
            </Card>
          </div>

          <Card size="sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Terminal className="size-4 text-primary" />
                {t("launch.report.fullLaunchLog")}
                <span className="text-xs font-normal text-muted-foreground">
                  ({consoleLines.length})
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="max-h-[min(40vh,24rem)] overflow-y-auto rounded-lg border border-border/50 bg-muted/40 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">
                {detail.consoleLog || t("launch.logLibrary.emptyLogs")}
              </div>
            </CardContent>
          </Card>

          {detail.crashReport ? (
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2 text-destructive">
                  <FileWarning className="size-4" />
                  {t("launch.logLibrary.crashReport")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="max-h-56 overflow-y-auto rounded-lg bg-destructive/5 border border-destructive/10 p-3 text-[11px] font-mono whitespace-pre-wrap break-all">
                  {detail.crashReport}
                </div>
              </CardContent>
            </Card>
          ) : (
            detail.meta.status === "crashed" && (
              <div className="flex items-center gap-2 text-xs text-amber-600">
                <AlertTriangle className="size-3.5" />
                {t("launch.logLibrary.noCrashReport")}
              </div>
            )
          )}

          {detail.launchParameters && (
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Code className="size-4 text-primary" />
                  {t("launch.report.launchParameters")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="max-h-48 overflow-y-auto rounded-lg bg-muted/50 p-3 text-[11px] font-mono text-muted-foreground whitespace-pre-wrap break-all">
                  {detail.launchParameters}
                </div>
              </CardContent>
            </Card>
          )}

          <PackListCard
            icon={<Package className="size-4 text-primary" />}
            title={t("launch.logLibrary.mods")}
            items={mods.map(packItemLabel)}
          />
          <PackListCard
            icon={<Layers className="size-4 text-primary" />}
            title={t("launch.logLibrary.resourcepacks")}
            items={resourcepacks.map(packItemLabel)}
          />
          <PackListCard
            icon={<Boxes className="size-4 text-primary" />}
            title={t("launch.logLibrary.datapacks")}
            items={datapacks.map(packItemLabel)}
          />
          <PackListCard
            icon={<Sparkles className="size-4 text-primary" />}
            title={t("launch.logLibrary.shaderpacks")}
            items={shaderpacks.map(packItemLabel)}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function packItemLabel(item: unknown): string {
  if (typeof item === "string") return item;
  if (item && typeof item === "object") {
    const obj = item as Record<string, unknown>;
    if (typeof obj.name === "string" && obj.name) return obj.name;
    if (typeof obj.file_name === "string" && obj.file_name) return obj.file_name;
    if (typeof obj.fileName === "string" && obj.fileName) return obj.fileName;
  }
  return String(item);
}

function PackListCard({
  icon,
  title,
  items,
}: {
  icon: React.ReactNode;
  title: string;
  items: string[];
}) {
  return (
    <Card size="sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          {icon}
          {title}
          <span className="text-xs font-normal text-muted-foreground">
            ({items.length})
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="text-xs text-muted-foreground">—</p>
        ) : (
          <div className="max-h-40 overflow-y-auto rounded-lg bg-muted/40 p-2 text-[11px] space-y-1">
            {items.map((name, i) => (
              <div key={`${name}-${i}`} className="truncate font-mono">
                {name}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
