"use client";

import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { isTauriRuntime } from "@/lib/tauri-runtime";
import { appLog } from "@/lib/runtime-log";
import { useI18n } from "@/components/i18n/use-i18n";
import { useCornerNotice } from "@/components/global/corner-notice";

type GameExitedPayload = {
  pid: number;
  exitCode: number;
  gameDir?: string;
  terminationRequested?: boolean;
  reportFileName?: string | null;
};

function joinGameSubdir(gameDir: string, subdir: string): string {
  const base = gameDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const sub = subdir.replace(/\\/g, "/").replace(/^\/+/, "");
  return `${base}/${sub}`;
}

async function resolveReportFileName(
  pid: number | null,
  initial: string | null,
): Promise<string | null> {
  if (initial) return initial;
  if (pid == null || !isTauriRuntime()) return null;

  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const found = await invoke<string | null>("find_latest_game_launch_report_for_pid", {
        pid,
      });
      if (found) return found;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250 + attempt * 150));
  }
  return null;
}

export function GameExitErrorDialog() {
  const { t } = useI18n();
  const { pushNotice } = useCornerNotice();
  const [open, setOpen] = useState(false);
  const [gameDir, setGameDir] = useState<string | null>(null);
  const [pid, setPid] = useState<number | null>(null);
  const [reportFileName, setReportFileName] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let active = true;
    let unlisten: (() => void) | undefined;

    void listen<GameExitedPayload | number>("game-exited", (event) => {
      if (!active) return;
      const payload = event.payload;
      const exitCode = typeof payload === "number" ? payload : payload.exitCode;
      if (exitCode !== 1) return;
      if (typeof payload !== "number" && payload.terminationRequested) return;

      const dir =
        typeof payload === "number"
          ? ""
          : typeof payload.gameDir === "string"
            ? payload.gameDir.trim()
            : "";
      const nextPid = typeof payload === "number" ? null : payload.pid;
      const nextReport =
        typeof payload === "number" ? null : payload.reportFileName ?? null;

      setGameDir(dir || null);
      setPid(nextPid);
      setReportFileName(nextReport);
      setOpen(true);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const openSubdir = useCallback(
    async (subdir: "logs" | "crash-reports") => {
      if (!gameDir) return;
      const path = joinGameSubdir(gameDir, subdir);
      try {
        await invoke("vm_open_path", { path });
      } catch (error) {
        appLog.error("launch", `打开${subdir}目录失败`, {
          path,
          error: String(error),
        });
      }
    },
    [gameDir],
  );

  const exportFullReport = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setExporting(true);
    try {
      const fileName = await resolveReportFileName(pid, reportFileName);
      if (!fileName) {
        appLog.error("launch", "导出完整报告失败：报告尚未就绪");
        pushNotice({
          variant: "error",
          message: t("launch.report.exportFailed"),
        });
        return;
      }
      setReportFileName(fileName);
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
      appLog.error("launch", "导出完整报告失败", {
        error: String(error),
      });
      pushNotice({
        variant: "error",
        message: t("launch.report.exportFailed"),
      });
    } finally {
      setExporting(false);
    }
  }, [pid, reportFileName, pushNotice, t]);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      title={t("launch.provider.gameErrorTitle")}
      lockDismiss={exporting}
      actions={[
        {
          label: t("launch.provider.viewLogs"),
          variant: "outline",
          disabled: !gameDir || exporting,
          onClick: () => void openSubdir("logs"),
        },
        {
          label: t("launch.provider.viewCrashReports"),
          variant: "outline",
          disabled: !gameDir || exporting,
          onClick: () => void openSubdir("crash-reports"),
        },
        {
          label: t("launch.provider.exportFullReport"),
          variant: "outline",
          disabled: exporting,
          loading: exporting,
          onClick: () => void exportFullReport(),
        },
        {
          label: t("common.confirm"),
          variant: "primary",
          disabled: exporting,
          onClick: () => setOpen(false),
        },
      ]}
    >
      {t("launch.provider.gameErrorDescription")}
    </ConfirmDialog>
  );
}
