"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useLaunchContext } from "@/components/launch/launch-provider";
import { useI18n, type TranslationKey } from "@/components/i18n/use-i18n";
import { useCornerNotice } from "@/components/global/corner-notice";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Code,
  Download,
  FileBarChart,
  Flag,
  List,
  Loader2,
  Play,
  Square,
  Terminal,
  XCircle,
} from "lucide-react";
import { formatDuration } from "@/components/launch/launch-analyzer";
import { cn } from "@/lib/utils";
import { isTauriRuntime } from "@/lib/tauri-runtime";
import type { LaunchAnalysisReport, LaunchLogEntry, Log4jLogEntry } from "@/types";

type ReportFinalStatus = LaunchAnalysisReport["finalStatus"];
const FINAL_STATUS_KEYS: Record<ReportFinalStatus, string> = {
  running: "launch.report.statusRunning",
  stopped: "launch.report.statusStopped",
  error: "launch.report.statusError",
  in_progress: "launch.report.statusInProgress",
  idle: "launch.report.statusIdle",
  timeout: "launch.report.statusTimeout",
  cancelled: "launch.report.statusCancelled",
  crashed: "launch.report.statusCrashed",
  normal: "launch.report.statusNormal",
  terminated: "launch.report.statusTerminated",
} as const;

const FAILURE_STATUSES: Set<LaunchAnalysisReport["finalStatus"]> = new Set([
  "error",
  "timeout",
  "crashed",
]);

export function LaunchReportButton() {
  const { t } = useI18n();
  const { pushNotice } = useCornerNotice();
  const { generateReport, logs, exportLaunchReport, lastCompletedSession, status } =
    useLaunchContext();
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const report = useMemo<LaunchAnalysisReport>(
    () => generateReport(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [logs, generateReport, lastCompletedSession, status, nowTick],
  );

  const displayLogs = report.reportLogs ?? logs;
  const isLive =
    report.finalStatus === "running" || report.finalStatus === "in_progress";

  useEffect(() => {
    if (!open || !isLive) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open, isLive]);

  const hasSomethingToReport =
    displayLogs.length > 0 || lastCompletedSession != null;
  const failed =
    report.finalStatus !== "cancelled" &&
    report.finalStatus !== "terminated" &&
    (FAILURE_STATUSES.has(report.finalStatus) || report.errorCount > 0);

  const handleExportZip = async () => {
    if (!isTauriRuntime()) return;
    setExporting(true);
    try {
      const defaultName =
        report.reportFileName ??
        lastCompletedSession?.reportFileName ??
        `launch-report-${report.startedAt ?? Date.now()}.zip`;
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dest = await save({
        defaultPath: defaultName,
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      });
      if (!dest) return;
      await exportLaunchReport(dest);
      pushNotice({
        variant: "success",
        message: t("launch.report.exportSuccess"),
      });
    } catch (err) {
      console.error("导出启动报告失败:", err);
      pushNotice({
        variant: "error",
        message: t("launch.report.exportFailed"),
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant={failed ? "destructive" : "outline"}
          className="w-full gap-2 text-xs"
          disabled={!hasSomethingToReport}
        >
          {report.finalStatus === "in_progress" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : failed ? (
            <AlertTriangle className="size-3.5" />
          ) : (
            <FileBarChart className="size-3.5" />
          )}
          {t("launch.report.launchAnalysis")}
          {report.errorCount > 0 && (
            <Badge variant="destructive" className="ml-auto text-[10px] px-1 py-0 h-4">
              {report.errorCount}
            </Badge>
          )}
          {report.warnCount > 0 && report.errorCount === 0 && (
            <Badge variant="secondary" className="ml-auto text-[10px] px-1 py-0 h-4">
              {report.warnCount}
            </Badge>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex h-[min(90vh,56rem)] w-[min(100vw-2rem,64rem)] max-w-none flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="px-6 pt-6 pb-4 shrink-0">
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="flex items-center gap-2 text-base">
              <FileBarChart className="size-4 text-primary" />
              {t("launch.report.launchAnalysisReport")}
            </DialogTitle>
            <Button
              size="sm"
              variant="ghost"
              className="h-8 px-2 text-xs"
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
          </div>
        </DialogHeader>
        <div className="px-6 pt-4 pb-6 overflow-y-auto space-y-4 flex-1 min-h-0">
          {/* Summary cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-1.5">
                  <Flag className="size-3.5 text-muted-foreground" />
                  {t("launch.report.finalStatus")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-2">
                  {report.finalStatus === "error" ||
                  report.finalStatus === "timeout" ||
                  report.finalStatus === "crashed" ? (
                    <XCircle className="size-4 text-destructive" />
                  ) : report.finalStatus === "cancelled" ||
                    report.finalStatus === "terminated" ? (
                    <Square className="size-4 text-muted-foreground" />
                  ) : report.finalStatus === "running" ||
                    report.finalStatus === "stopped" ||
                    report.finalStatus === "normal" ? (
                    <CheckCircle2 className="size-4 text-emerald-500" />
                  ) : report.finalStatus === "in_progress" ? (
                    <Play className="size-4 text-primary" />
                  ) : (
                    <Loader2 className="size-4 text-muted-foreground" />
                  )}
                  <span className="text-sm font-semibold">
                    {t(FINAL_STATUS_KEYS[report.finalStatus] as TranslationKey)}
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-1.5">
                  <BarChart3 className="size-3.5 text-muted-foreground" />
                  {t("launch.report.totalDuration")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <span className="text-sm font-semibold font-mono">
                  {formatDuration(
                    isLive && report.startedAt
                      ? Math.max(0, nowTick - report.startedAt)
                      : report.totalDurationMs,
                  )}
                </span>
              </CardContent>
            </Card>

            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs">{t("launch.report.exitCode")}</CardTitle>
              </CardHeader>
              <CardContent>
                <span className="text-sm font-semibold font-mono">
                  {report.exitCode != null ? report.exitCode : "—"}
                </span>
              </CardContent>
            </Card>

            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-1.5">
                  <List className="size-3.5 text-muted-foreground" />
                  {t("launch.report.logLines")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <span className="text-sm font-semibold font-mono">
                  {report.totalLogLines.toLocaleString()}
                </span>
              </CardContent>
            </Card>
          </div>

          {report.errorSamples.length > 0 && (
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2 text-destructive">
                  <XCircle className="size-4" />
                  {t("launch.report.errorSamples")}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5">
                {report.errorSamples.map((e, i) => (
                  <div
                    key={i}
                    className="rounded-lg bg-destructive/5 border border-destructive/10 p-2 text-[11px] text-destructive break-words font-mono"
                  >
                    {e}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Log4j logs with problem association */}
          {report.log4jLogs && report.log4jLogs.length > 0 && (
            <Log4jLogsSection logs={report.log4jLogs} t={t} />
          )}

          {displayLogs.length > 0 && <FullLaunchLogsSection logs={displayLogs} t={t} />}

          {/* Launch parameters */}
          {report.launchParameters && (
            <Card size="sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Code className="size-4 text-primary" />
                  {t("launch.report.launchParameters")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="max-h-48 overflow-y-auto rounded-lg bg-muted/50 p-3 text-[11px] font-mono text-muted-foreground whitespace-pre-wrap break-all">
                  {report.launchParameters}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Log4jLogsSection({
  logs,
  t,
}: {
  logs: Log4jLogEntry[];
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}) {
  return (
    <Card size="sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Terminal className="size-4 text-primary" />
          {t("launch.report.log4jLogs")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-1 max-h-64 overflow-y-auto">
        {logs.map((l, i) => (
          <div
            key={i}
            className={cn(
              "rounded-md px-2 py-1.5 text-[11px] font-mono break-words",
              l.level === "ERROR" || l.level === "FATAL"
                ? "bg-destructive/5 text-destructive"
                : l.level === "WARN"
                  ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                  : "bg-muted/40 text-muted-foreground",
            )}
          >
            <span className="opacity-70">[{l.timestamp}]</span>{" "}
            <span className="font-semibold">[{l.level}]</span> {l.message}
            {l.relatedProblem ? (
              <div className="mt-0.5 text-[10px] opacity-80">
                {t("launch.report.relatedProblems")}: {l.relatedProblem}
              </div>
            ) : null}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function FullLaunchLogsSection({
  logs,
  t,
}: {
  logs: LaunchLogEntry[];
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}) {
  const MAX_SHOW = 500;
  const shown = logs.length > MAX_SHOW ? logs.slice(-MAX_SHOW) : logs;
  return (
    <Card size="sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Terminal className="size-4 text-primary" />
          {t("launch.report.fullLaunchLog")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="max-h-72 overflow-y-auto rounded-lg bg-muted/50 p-3 space-y-0.5 text-[11px] font-mono">
          {logs.length > MAX_SHOW && (
            <div className="text-muted-foreground pb-1">
              {t("launch.report.moreLogs", { count: logs.length - MAX_SHOW })}
            </div>
          )}
          {shown.map((log) => (
            <div key={log.id} className="break-all text-muted-foreground">
              <span className="opacity-60">[{log.timestamp}]</span>{" "}
              <span
                className={cn(
                  "font-semibold",
                  log.level === "error" || log.level === "fatal"
                    ? "text-destructive"
                    : log.level === "warn"
                      ? "text-amber-600 dark:text-amber-400"
                      : "",
                )}
              >
                [{log.level.toUpperCase()}]
              </span>{" "}
              {log.message}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
