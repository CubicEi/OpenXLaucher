"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAccountContext } from "@/components/accounts/account-provider";
import { isTauriRuntime } from "@/lib/tauri-runtime";
import { isAutoJavaSelection, JAVA_AUTO_SELECT_PATH } from "@/lib/java-paths";
import { appLog } from "@/lib/runtime-log";
import {
  launchTrace,
  launchTraceError,
  launchTraceWarn,
} from "@/lib/launch-trace-log";
import { log4jParser } from "@/components/launch/log4j-progress-parser";
import { useI18n } from "@/components/i18n/use-i18n";
import { useCornerNotice } from "@/components/global/corner-notice";
import { analyzeLaunchLogs } from "@/components/launch/launch-analyzer";
import { setLaunchInFlight } from "@/lib/launch-in-flight";
import {
  effectiveVersionFolder,
  resolveLaunchProfile,
} from "@/lib/version-profile";
import type {
  GameLaunchReportDetail,
  LaunchAnalysisReport,
  LaunchConfig,
  LaunchLogEntry,
  LaunchProgress,
  LaunchStatus,
  LastCompletedLaunchSession,
  RunningLaunchInstance,
} from "@/types";

/** 默认启动配置 */
export const DEFAULT_INITIAL_JVM_ARGS = `-XX:+UnlockExperimentalVMOptions
-XX:+DisableExplicitGC
-XX:MaxGCPauseMillis=200
-Dfml.ignorePatchDiscrepancies=true
-Dfml.ignoreInvalidMinecraftCertificates=true
-Duser.language=zh
-Duser.country=CN
-Dminecraft.api.env=production
-Dminecraft.api.location=https://api.minecraftservices.com/
-Dfml.readTimeout=180
-Dio.netty.allocator.type=unpooled`;

const DEFAULT_LAUNCH_CONFIG: LaunchConfig = {
  minecraftPath: "",
  javaPath: "",
  wrapperPath: "",
  processPriority: "medium",
  maxMemory: "2048",
  autoMemory: true,
  versionName: "",
  minecraftVersion: "",
  loadType: "0",
  loadName: "",
  playerName: "",
  authToken: "",
  uuid: "",
  windowWidth: "873",
  windowHeight: "486",
  authlibInjectorPath: "",
  yggdrasilApi: "",
  prefetchedData: "",
  customJvmArgs: DEFAULT_INITIAL_JVM_ARGS,
};

const MAX_LOG_ENTRIES = 500;

function parseConsoleLogToEntries(consoleLog: string): LaunchLogEntry[] {
  const lines = consoleLog.split(/\r?\n/).filter((l) => l.length > 0);
  return lines.map((message, index) => {
    const upper = message.toUpperCase();
    let level: LaunchLogEntry["level"] = "info";
    if (upper.includes("[ERROR]") || upper.includes("[FATAL]") || upper.startsWith("STDERR:")) {
      level = "error";
    } else if (upper.includes("[WARN]") || upper.includes("[WARNING]")) {
      level = "warn";
    }
    return {
      id: index + 1,
      timestamp: "",
      level,
      message,
    };
  });
}

function detailToCompletedSession(
  detail: GameLaunchReportDetail,
): LastCompletedLaunchSession {
  const statusRaw = detail.meta.status;
  const status: LastCompletedLaunchSession["status"] =
    statusRaw === "terminated" || statusRaw === "crashed" || statusRaw === "normal"
      ? statusRaw
      : detail.meta.terminationRequested
        ? "terminated"
        : detail.meta.exitCode && detail.meta.exitCode !== 0
          ? "crashed"
          : "normal";
  const startedAt = Date.parse(detail.meta.startedAt);
  const endedAt = detail.meta.endedAt ? Date.parse(detail.meta.endedAt) : NaN;
  return {
    pid: detail.meta.pid,
    logs: parseConsoleLogToEntries(detail.consoleLog),
    status,
    exitCode: detail.meta.exitCode,
    startedAt: Number.isFinite(startedAt) ? startedAt : null,
    endedAt: Number.isFinite(endedAt) ? endedAt : null,
    launchParameters: detail.launchParameters || null,
    reportFileName: detail.meta.fileName || null,
    displayName: detail.meta.displayName,
  };
}

function appendFullLogEntry(
  prev: LaunchLogEntry[],
  entry: LaunchLogEntry,
): LaunchLogEntry[] {
  return [...prev, entry];
}

/** 首次启动时需由用户决定的游戏目录（开箱弹窗中展示） */
export interface GameDirChoicePrompt {
  /**
   * 首次启动 — Windows：标准目录 / 便携目录；其他平台：标准目录 / 自定义目录。
   * missing_dir — 已配置的游戏目录不存在：删除（重建）/ 移动（重新定位）。
   */
  kind: "standard_or_portable" | "standard_or_custom" | "missing_dir";
  standardPath: string;
  portablePath: string;
  missingPath: string;
  error: string | null;
}

export type GameDirChoice =
  | { choice: "standard" }
  | { choice: "portable" }
  | { choice: "custom"; customPath: string }
  | { choice: "recreate" }
  | { choice: "relocate"; customPath: string };

type FirstLaunchSetupResult = {
  executed: boolean;
  recommended_memory_mb: number;
  selected_java_path: string;
  selected_minecraft_path: string;
  needs_choice: boolean;
  choice_kind: GameDirChoicePrompt["kind"];
  standard_minecraft_path: string;
  portable_minecraft_path: string;
  missing_minecraft_path: string;
};

interface LaunchContextValue {
  config: LaunchConfig;
  updateConfig: (patch: Partial<LaunchConfig>) => void;
  status: LaunchStatus;
  logs: LaunchLogEntry[];
  logsByPid: Record<number, LaunchLogEntry[]>;
  selectedLogPid: number | null;
  setSelectedLogPid: (pid: number | null) => void;
  runningInstances: RunningLaunchInstance[];
  errorMessage: string | null;
  launchGame: (overrides?: Partial<LaunchConfig>) => Promise<void>;
  cancelLaunch: () => Promise<void>;
  clearLogs: () => void;
  lastCommandArgs: string | null;
  lastLaunchTime: string | null;
  configLoaded: boolean;
  gameDirChoicePrompt: GameDirChoicePrompt | null;
  submitGameDirChoice: (choice: GameDirChoice) => void;
  progress: LaunchProgress | null;
  launchStartedAt: number | null;
  launchEndedAt: number | null;
  lastExitCode: number | null;
  lastCompletedSession: LastCompletedLaunchSession | null;
  generateReport: () => LaunchAnalysisReport;
  exportLaunchReport: (destPath: string) => Promise<string>;
}

const LaunchContext = createContext<LaunchContextValue | null>(null);

export function useLaunchContext() {
  const ctx = useContext(LaunchContext);
  if (!ctx) {
    throw new Error("useLaunchContext must be used within LaunchProvider");
  }
  return ctx;
}

function appendLogEntry(
  prev: LaunchLogEntry[],
  entry: LaunchLogEntry,
): LaunchLogEntry[] {
  const next = [...prev, entry];
  return next.length > MAX_LOG_ENTRIES ? next.slice(-MAX_LOG_ENTRIES) : next;
}

function deriveStatus(options: {
  launchInFlight: boolean;
  instances: RunningLaunchInstance[];
  lastStatusHint: LaunchStatus | null;
}): LaunchStatus {
  const { launchInFlight, instances, lastStatusHint } = options;
  if (launchInFlight) {
    return lastStatusHint === "launching" ? "launching" : "preparing";
  }
  if (instances.length === 0) {
    return lastStatusHint === "error"
      ? "error"
      : lastStatusHint === "stopped"
        ? "stopped"
        : "idle";
  }
  if (instances.some((i) => !i.fullyStarted)) {
    return "launching";
  }
  return "running";
}

export function LaunchProvider({ children }: { children: React.ReactNode }) {
  const { t, language } = useI18n();
  const { pushNotice } = useCornerNotice();
  const [config, setConfig] = useState<LaunchConfig>(DEFAULT_LAUNCH_CONFIG);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [status, setStatus] = useState<LaunchStatus>("idle");
  const [logsByPid, setLogsByPid] = useState<Record<number, LaunchLogEntry[]>>({});
  const [selectedLogPid, setSelectedLogPid] = useState<number | null>(null);
  const [runningInstances, setRunningInstances] = useState<RunningLaunchInstance[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastCommandArgs, setLastCommandArgs] = useState<string | null>(null);
  const [lastLaunchTime, setLastLaunchTime] = useState<string | null>(null);
  const [progress, setProgress] = useState<LaunchProgress | null>(null);
  const [launchStartedAt, setLaunchStartedAt] = useState<number | null>(null);
  const [launchEndedAt, setLaunchEndedAt] = useState<number | null>(null);
  const [lastExitCode, setLastExitCode] = useState<number | null>(null);
  const [lastCompletedSession, setLastCompletedSession] =
    useState<LastCompletedLaunchSession | null>(null);
  const logIdRef = useRef(0);
  const pendingLogsRef = useRef<LaunchLogEntry[]>([]);
  /** Uncapped per-pid logs for analysis report / lastCompletedSession (live console stays capped). */
  const fullLogsByPidRef = useRef<Record<number, LaunchLogEntry[]>>({});
  const pendingFullLogsRef = useRef<LaunchLogEntry[]>([]);
  const launchStartedAtRef = useRef<number | null>(null);
  const lastCommandArgsRef = useRef<string | null>(null);
  const launchInFlightRef = useRef(false);
  /** Bumped on each launch start and on cancel; stale launchGame loops exit when mismatched. */
  const launchGenerationRef = useRef(0);
  const launchCancelledRef = useRef(false);
  const statusHintRef = useRef<LaunchStatus | null>(null);
  const [lastLaunchOutcome, setLastLaunchOutcome] = useState<
    "cancelled" | "failed" | null
  >(null);
  const fullyStartedPidsRef = useRef<Set<number>>(new Set());
  const instancesRef = useRef<RunningLaunchInstance[]>([]);
  const selectedLogPidRef = useRef<number | null>(null);
  const [gameDirChoicePrompt, setGameDirChoicePrompt] =
    useState<GameDirChoicePrompt | null>(null);
  const gameDirChoiceResolverRef = useRef<((choice: GameDirChoice) => void) | null>(null);

  const submitGameDirChoice = useCallback((choice: GameDirChoice) => {
    const resolve = gameDirChoiceResolverRef.current;
    gameDirChoiceResolverRef.current = null;
    resolve?.(choice);
  }, []);

  const syncLaunchInFlight = useCallback((active: boolean) => {
    launchInFlightRef.current = active;
    setLaunchInFlight(active);
  }, []);

  const syncStatus = useCallback((instances: RunningLaunchInstance[]) => {
    instancesRef.current = instances;
    setStatus(
      deriveStatus({
        launchInFlight: launchInFlightRef.current,
        instances,
        lastStatusHint: statusHintRef.current,
      }),
    );
  }, []);

  // 本地配置先恢复，使首屏不必等待原生 I/O；原生路径查询完成后再无缝合并。
  useEffect(() => {
    let cancelled = false;
    let savedConfig: Partial<LaunchConfig> = {};
    try {
      const saved = window.localStorage.getItem("openx-launch-config");
      if (saved) savedConfig = JSON.parse(saved);
      const savedTime = window.localStorage.getItem("openx-last-launch-time");
      if (savedTime) setLastLaunchTime(savedTime);
    } catch { /* ignore */ }

    let nativePathsResolved = false;
    let localConfigApplied = false;

    const tryMarkLoaded = () => {
      if (!cancelled && localConfigApplied && nativePathsResolved) {
        appLog.info("launch", "config loaded", {
          localConfigApplied,
          nativePathsResolved,
        });
        setConfigLoaded(true);
      }
    };

    queueMicrotask(() => {
      if (cancelled) return;
      setConfig((prev) => ({ ...prev, ...savedConfig }));
      localConfigApplied = true;
      tryMarkLoaded();
    });

    const loadNativePaths = async () => {
      if (!isTauriRuntime()) {
        nativePathsResolved = true;
        tryMarkLoaded();
        return;
      }
      try {
        let setup = await invoke<FirstLaunchSetupResult>("run_portable_first_launch_setup", {
          choice: null,
          customPath: null,
        });
        let choiceError: string | null = null;
        while (setup.needs_choice) {
          const prompt: GameDirChoicePrompt = {
            kind: setup.choice_kind,
            standardPath: setup.standard_minecraft_path,
            portablePath: setup.portable_minecraft_path,
            missingPath: setup.missing_minecraft_path,
            error: choiceError,
          };
          const picked = await new Promise<GameDirChoice>((resolve) => {
            gameDirChoiceResolverRef.current = resolve;
            setGameDirChoicePrompt(prompt);
          });
          if (cancelled) return;
          try {
            setup = await invoke<FirstLaunchSetupResult>("run_portable_first_launch_setup", {
              choice: picked.choice,
              customPath: "customPath" in picked ? picked.customPath : null,
            });
            choiceError = null;
          } catch (choiceErr) {
            choiceError = String(choiceErr);
          }
        }
        setGameDirChoicePrompt(null);

        const pathsCfg = await invoke<{
          selected_java_path: string;
          selected_minecraft_path: string;
        }>("get_launcher_paths_config");

        try {
          await invoke<string | null>("maybe_install_bundled_modpack_cmd");
        } catch (bundledErr) {
          console.warn("bundled modpack install:", bundledErr);
        }

        if (cancelled) return;

        const autoMemory =
          typeof savedConfig.autoMemory === "boolean"
            ? savedConfig.autoMemory
            : setup.executed ||
              !savedConfig.maxMemory ||
              savedConfig.maxMemory === DEFAULT_LAUNCH_CONFIG.maxMemory;

        setConfig((prev) => ({
          ...prev,
          autoMemory,
          ...(autoMemory
            ? { maxMemory: String(setup.recommended_memory_mb) }
            : {}),
          javaPath: pathsCfg.selected_java_path || JAVA_AUTO_SELECT_PATH,
          ...(pathsCfg.selected_minecraft_path
            ? { minecraftPath: pathsCfg.selected_minecraft_path }
            : {}),
        }));
      } catch {
        /* ignore */
      } finally {
        nativePathsResolved = true;
        tryMarkLoaded();
      }
    };

    void loadNativePaths();
    return () => { cancelled = true; };
  }, []);

  // 恢复已在跑的进程（热重载 / 重启前端）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    void invoke<{
      running: boolean;
      instances?: RunningLaunchInstance[];
    }>("get_running_game_state")
      .then((state) => {
        if (cancelled) return;
        const instances = state.instances ?? [];
        setRunningInstances(instances);
        instancesRef.current = instances;
        for (const inst of instances) {
          if (inst.fullyStarted) fullyStartedPidsRef.current.add(inst.pid);
        }
        if (instances.length > 0) {
          setSelectedLogPid((prev) => prev ?? instances[instances.length - 1]!.pid);
          syncStatus(instances);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [syncStatus]);

  const {
    profiles,
    selectedProfile,
    prepareMicrosoftAccountForLaunch,
    cancelMicrosoftLogin,
  } = useAccountContext();

  useEffect(() => {
    selectedLogPidRef.current = selectedLogPid;
  }, [selectedLogPid]);

  useEffect(() => {
    launchStartedAtRef.current = launchStartedAt;
  }, [launchStartedAt]);

  useEffect(() => {
    lastCommandArgsRef.current = lastCommandArgs;
  }, [lastCommandArgs]);

  const pushLogToPid = useCallback((pid: number, entry: LaunchLogEntry) => {
    fullLogsByPidRef.current[pid] = appendFullLogEntry(
      fullLogsByPidRef.current[pid] ?? [],
      entry,
    );
    setLogsByPid((prev) => ({
      ...prev,
      [pid]: appendLogEntry(prev[pid] ?? [], entry),
    }));
  }, []);

  const addPendingOrSelectedLog = useCallback(
    (level: LaunchLogEntry["level"], message: string) => {
      const entry: LaunchLogEntry = {
        id: ++logIdRef.current,
        timestamp: new Date().toLocaleTimeString(),
        level,
        message,
      };
      const targetPid = selectedLogPidRef.current;
      if (targetPid != null && instancesRef.current.some((i) => i.pid === targetPid)) {
        pushLogToPid(targetPid, entry);
        return;
      }
      pendingFullLogsRef.current = appendFullLogEntry(pendingFullLogsRef.current, entry);
      pendingLogsRef.current = appendLogEntry(pendingLogsRef.current, entry);
      // 尚无 pid 时也刷新到「未绑定」视图
      setLogsByPid((prev) => ({ ...prev }));
    },
    [pushLogToPid],
  );

  // Cold start: load latest ZIP so analysis report stays available.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    void invoke<GameLaunchReportDetail | null>("get_latest_game_launch_report")
      .then((detail) => {
        if (cancelled || !detail) return;
        setLastCompletedSession((prev) => prev ?? detailToCompletedSession(detail));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const logs = useMemo(() => {
    if (selectedLogPid != null) {
      return logsByPid[selectedLogPid] ?? [];
    }
    return pendingLogsRef.current;
  }, [logsByPid, selectedLogPid]);

  const updateConfig = useCallback((patch: Partial<LaunchConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem("openx-launch-config", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const clearLogs = useCallback(() => {
    if (selectedLogPid != null) {
      setLogsByPid((prev) => ({ ...prev, [selectedLogPid]: [] }));
    } else {
      pendingLogsRef.current = [];
      setLogsByPid((prev) => ({ ...prev }));
    }
  }, [selectedLogPid]);

  // 监听游戏日志事件（来自 Minecraft log4j stdout/stderr）
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlisten: (() => void) | null = null;
    listen<{ pid?: number | null; level: string; message: string }>("game-log", (event) => {
      const { pid, level, message } = event.payload;
      const logLevel: "error" | "info" | "warn" =
        level === "error" || level === "warn" ? level : "info";

      if (launchInFlightRef.current || status === "launching" || status === "preparing") {
        const parsedProgress = log4jParser.parseLog(message);
        if (parsedProgress.stage) {
          const allStages = log4jParser.getAllStages();
          const currentStageIndex = allStages.findIndex((s) => s.id === parsedProgress.stage?.id);
          setProgress({
            currentStep: currentStageIndex + 1,
            totalSteps: allStages.length,
            currentStage: parsedProgress.stage.name,
            percentage: parsedProgress.progress,
          });
        }
      }

      const entry: LaunchLogEntry = {
        id: ++logIdRef.current,
        timestamp: new Date().toLocaleTimeString(),
        level: logLevel,
        message,
      };

      if (typeof pid === "number") {
        fullLogsByPidRef.current[pid] = appendFullLogEntry(
          fullLogsByPidRef.current[pid] ?? [],
          entry,
        );
        setLogsByPid((prev) => ({
          ...prev,
          [pid]: appendLogEntry(prev[pid] ?? [], entry),
        }));
      } else {
        pendingFullLogsRef.current = appendFullLogEntry(
          pendingFullLogsRef.current,
          entry,
        );
        pendingLogsRef.current = appendLogEntry(pendingLogsRef.current, entry);
        setLogsByPid((prev) => ({ ...prev }));
      }
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, [status]);

  // 新进程登记
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlisten: (() => void) | null = null;
    listen<{ pid: number; gameDir: string; displayName: string }>(
      "game-process-started",
      (event) => {
        const { pid, gameDir, displayName } = event.payload;
        const pending = pendingLogsRef.current;
        pendingLogsRef.current = [];
        const pendingFull = pendingFullLogsRef.current;
        pendingFullLogsRef.current = [];
        if (pendingFull.length > 0 || pending.length > 0) {
          fullLogsByPidRef.current[pid] = [
            ...pendingFull,
            ...(fullLogsByPidRef.current[pid] ?? []),
          ];
        }
        if (pending.length > 0) {
          setLogsByPid((prev) => {
            const merged = [...pending, ...(prev[pid] ?? [])];
            return {
              ...prev,
              [pid]:
                merged.length > MAX_LOG_ENTRIES
                  ? merged.slice(-MAX_LOG_ENTRIES)
                  : merged,
            };
          });
        }

        setRunningInstances((prev) => {
          if (prev.some((i) => i.pid === pid)) return prev;
          const next = [
            ...prev,
            { pid, gameDir, displayName, fullyStarted: false },
          ];
          syncStatus(next);
          return next;
        });
        setSelectedLogPid(pid);
        syncLaunchInFlight(false);
        statusHintRef.current = "launching";
        setStatus("launching");
      },
    ).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, [syncStatus, syncLaunchInFlight]);

  // 监听游戏进程退出事件
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlisten: (() => void) | null = null;
    listen<{
      pid: number;
      exitCode: number;
      gameDir?: string;
      terminationRequested?: boolean;
      reportFileName?: string | null;
    } | number>("game-exited", (event) => {
      const payload = event.payload;
      const exitCode = typeof payload === "number" ? payload : payload.exitCode;
      const pid = typeof payload === "number" ? null : payload.pid;
      const reportFileName =
        typeof payload === "number" ? null : payload.reportFileName ?? null;
      const userCancelledExit =
        launchCancelledRef.current ||
        (typeof payload !== "number" && payload.terminationRequested === true);
      const hadFullyStarted =
        pid != null
          ? fullyStartedPidsRef.current.has(pid)
          : fullyStartedPidsRef.current.size > 0;
      if (pid != null) fullyStartedPidsRef.current.delete(pid);

      const now = Date.now();
      const timeStr = new Date(now).toLocaleString();
      setLastLaunchTime(timeStr);
      setLaunchEndedAt(now);
      if (userCancelledExit) {
        launchCancelledRef.current = false;
        setLastExitCode(null);
      } else {
        setLastExitCode(exitCode);
      }
      try { localStorage.setItem("openx-last-launch-time", timeStr); } catch { /* ignore */ }

      if (!userCancelledExit) {
        const exitEntry: LaunchLogEntry = {
          id: ++logIdRef.current,
          timestamp: new Date(now).toLocaleTimeString(),
          level: exitCode === 0 || hadFullyStarted ? "info" : "warn",
          message: t("launch.provider.gameExitedWithCodeExitCode", { exitCode }),
        };
        if (pid != null) {
          pushLogToPid(pid, exitEntry);
        } else {
          pendingFullLogsRef.current = appendFullLogEntry(
            pendingFullLogsRef.current,
            exitEntry,
          );
          pendingLogsRef.current = appendLogEntry(pendingLogsRef.current, exitEntry);
        }
      }

      if (pid != null) {
        const fullLogs = fullLogsByPidRef.current[pid] ?? [];
        const sessionStatus: LastCompletedLaunchSession["status"] = userCancelledExit
          ? "terminated"
          : exitCode !== 0
            ? "crashed"
            : "normal";
        const displayName =
          instancesRef.current.find((i) => i.pid === pid)?.displayName;
        setLastCompletedSession({
          pid,
          logs: fullLogs,
          status: sessionStatus,
          exitCode: userCancelledExit ? null : exitCode,
          startedAt: launchStartedAtRef.current,
          endedAt: now,
          launchParameters: lastCommandArgsRef.current,
          reportFileName,
          displayName,
        });
      }

      setRunningInstances((prev) => {
        const next = pid != null ? prev.filter((i) => i.pid !== pid) : [];
        if (next.length === 0) {
          setProgress(null);
          log4jParser.reset();
          if (userCancelledExit) {
            statusHintRef.current = null;
          } else {
            statusHintRef.current =
              exitCode === 0 || hadFullyStarted ? "stopped" : "error";
          }
        }
        syncStatus(next);
        setSelectedLogPid((current) => {
          if (pid != null && current === pid) {
            return next.length > 0 ? next[next.length - 1]!.pid : null;
          }
          return current;
        });
        return next;
      });
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, [t, pushLogToPid, syncStatus]);

  // 监听游戏完全启动事件（JVM 启动完成、资源加载完成）
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlisten: (() => void) | null = null;
    listen<{ pid: number } | number>("game-fully-started", (event) => {
      const payload = event.payload;
      const pid = typeof payload === "number" ? payload : payload.pid;
      fullyStartedPidsRef.current.add(pid);
      setProgress(null);

      setRunningInstances((prev) => {
        const next = prev.map((i) =>
          i.pid === pid ? { ...i, fullyStarted: true } : i,
        );
        syncStatus(next);
        return next;
      });

      pushLogToPid(pid, {
        id: ++logIdRef.current,
        timestamp: new Date().toLocaleTimeString(),
        level: "info",
        message: t("launch.provider.gameFullyStartedPidPidStoppedJvmTracking", { pid }),
      });
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, [t, pushLogToPid, syncStatus]);

  // 监听启动进度事件
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlisten: (() => void) | null = null;
    listen<{ current_step: number; total_steps: number; current_stage: string; percentage: number }>("launch-progress", (event) => {
      const { current_step, total_steps, current_stage, percentage } = event.payload;
      setProgress({
        currentStep: current_step,
        totalSteps: total_steps,
        currentStage: current_stage,
        percentage: percentage,
      });
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []);

  const abortLaunchUi = useCallback(
    (logMessage?: string) => {
      const now = Date.now();
      if (logMessage) {
        addPendingOrSelectedLog("warn", logMessage);
      }
      setErrorMessage(null);
      setLastExitCode(null);
      setLastLaunchOutcome("cancelled");
      setLaunchEndedAt(now);
      syncLaunchInFlight(false);
      statusHintRef.current = null;
      syncStatus(instancesRef.current);
      setProgress(null);
    },
    [addPendingOrSelectedLog, syncLaunchInFlight, syncStatus],
  );

  const cancelLaunch = useCallback(
    async () => {
      const instances = instancesRef.current;
      const inLaunchSession =
        launchInFlightRef.current ||
        status === "preparing" ||
        status === "launching";

      if (
        !inLaunchSession &&
        instances.length === 0 &&
        status !== "running"
      ) {
        return;
      }

      // Invalidate in-flight launchGame and stop Microsoft prep immediately.
      launchGenerationRef.current += 1;
      launchCancelledRef.current = true;
      if (inLaunchSession) {
        cancelMicrosoftLogin();
      }

      const targetPid =
        selectedLogPid != null && instances.some((i) => i.pid === selectedLogPid)
          ? selectedLogPid
          : instances.length > 0
            ? instances[instances.length - 1]!.pid
            : null;

      const cancelledMessage = t("launch.provider.launchCancelledByUser");

      // Optimistic UI: show stopped right away; kill runs silently in background.
      if (targetPid != null) {
        fullyStartedPidsRef.current.delete(targetPid);
        const next = instances.filter((i) => i.pid !== targetPid);
        instancesRef.current = next;
        setRunningInstances(next);
        setSelectedLogPid((current) => {
          if (current === targetPid) {
            return next.length > 0 ? next[next.length - 1]!.pid : null;
          }
          return current;
        });
      }

      abortLaunchUi(cancelledMessage);

      void invoke<string>("kill_game_process", { pid: targetPid })
        .then((result) => {
          if (targetPid != null) {
            pushLogToPid(targetPid, {
              id: ++logIdRef.current,
              timestamp: new Date().toLocaleTimeString(),
              level: "warn",
              message: result,
            });
          }
        })
        .catch(() => {
          /* UI already stopped; ignore kill errors */
        });
    },
    [
      status,
      selectedLogPid,
      pushLogToPid,
      cancelMicrosoftLogin,
      abortLaunchUi,
      t,
    ],
  );

  const beginLaunchUi = useCallback(() => {
    launchGenerationRef.current += 1;
    launchCancelledRef.current = false;
    setLastLaunchOutcome(null);
    setErrorMessage(null);
    setProgress(null);
    log4jParser.reset();
    const now = Date.now();
    setLaunchStartedAt(now);
    setLaunchEndedAt(null);
    setLastExitCode(null);
    syncLaunchInFlight(true);
    statusHintRef.current = "preparing";
    // 同步写入 React state，点击后立即切换启动中图标
    setStatus("preparing");
  }, [syncLaunchInFlight]);

  const failLaunchUi = useCallback(
    (msg: string) => {
      setLastLaunchOutcome("failed");
      setLaunchEndedAt(Date.now());
      syncLaunchInFlight(false);
      statusHintRef.current =
        instancesRef.current.length > 0 ? null : "error";
      if (instancesRef.current.length === 0) {
        setStatus("error");
      } else {
        syncStatus(instancesRef.current);
      }
      setErrorMessage(null);
      pushNotice({ variant: "error", message: msg });
      setProgress(null);
    },
    [syncStatus, syncLaunchInFlight, pushNotice],
  );

  const showLaunchValidationNotice = useCallback(
    (message: string) => {
      setErrorMessage(null);
      pushNotice({ variant: "error", message });
    },
    [pushNotice]
  );

  const launchGame = useCallback(
    async (overrides?: Partial<LaunchConfig>) => {
      const merged = { ...config, ...overrides };
      launchTrace("ui.click", "用户触发启动游戏");

      if (!merged.minecraftPath) {
        launchTraceWarn("ui.validate", "启动校验失败：未设置游戏目录");
        showLaunchValidationNotice(t("launch.provider.setTheMinecraftGameDirectory"));
        return;
      }
      if (!isAutoJavaSelection(merged.javaPath) && !merged.javaPath) {
        launchTraceWarn("ui.validate", "启动校验失败：未设置 Java");
        showLaunchValidationNotice(t("launch.provider.setAJavaPath"));
        return;
      }
      if (!merged.versionName) {
        launchTraceWarn("ui.validate", "启动校验失败：未选择实例");
        showLaunchValidationNotice(t("launch.provider.selectAGameVersion"));
        return;
      }

      const versionFolder = effectiveVersionFolder(merged);
      const launchProfile = resolveLaunchProfile(
        profiles,
        selectedProfile,
        merged.minecraftPath,
        versionFolder,
      );
      if (!launchProfile) {
        launchTraceWarn("ui.validate", "启动校验失败：未选择档案");
        showLaunchValidationNotice(t("launch.provider.selectAPlayerAccountFirst"));
        return;
      }

      launchTrace("ui.validate", "启动前校验通过", {
        versionName: merged.versionName,
        minecraftVersion: merged.minecraftVersion,
        loadType: merged.loadType,
        loadName: merged.loadName,
        authType: launchProfile.authType,
        playerName: launchProfile.name,
        javaAuto: isAutoJavaSelection(merged.javaPath),
      });

      // 校验通过后立刻进入「正在启动」，再做微软刷新 / 内存探测等耗时步骤
      beginLaunchUi();
      launchTrace("ui.preparing", "进入准备阶段 UI");
      const launchGen = launchGenerationRef.current;
      const sessionAborted = () => launchGenerationRef.current !== launchGen;

      addPendingOrSelectedLog("info", t("launch.provider.preparingLaunchArguments"));

      let microsoftAccessToken: string | null = null;
      if (launchProfile.authType === "microsoft") {
        launchTrace("ui.ms_prep", "开始准备微软正版令牌", {
          uuid: launchProfile.uuid,
        });
        const prep = await prepareMicrosoftAccountForLaunch(launchProfile);
        if (sessionAborted()) {
          launchTraceWarn("ui.cancelled", "启动会话已取消（微软准备后）");
          return;
        }
        if (!prep.ok) {
          const msg =
            prep.reason === "network"
              ? "无法连接微软服务器以刷新登录令牌，请检查网络后重试。"
              : prep.reason === "credentials"
                ? "当前正版账号缺少有效登录令牌，请在档案中重新登录微软账号。"
                : prep.reason === "cancelled"
                  ? "已取消微软登录，游戏未启动。"
                  : "微软账号准备失败，游戏未启动。";
          if (prep.reason === "cancelled" || sessionAborted()) {
            launchTraceWarn("ui.ms_prep", "用户取消启动准备", {
              reason: prep.reason,
            });
            abortLaunchUi(
              sessionAborted()
                ? t("launch.provider.launchCancelledByUser")
                : msg,
            );
          } else {
            launchTraceError("ui.ms_prep", "微软令牌准备失败", {
              reason: prep.reason,
              message: msg,
            });
            failLaunchUi(msg);
            addPendingOrSelectedLog("error", `${t("launch.provider.launchFailed")}: ${msg}`);
          }
          return;
        }
        microsoftAccessToken = prep.accessToken;
        launchTrace("ui.ms_prep", "微软令牌准备完成", {
          tokenLen: microsoftAccessToken.length,
        });
      }

      if (sessionAborted()) {
        return;
      }

      try {
        let launchMaxMemory = merged.maxMemory;
        if (merged.autoMemory !== false && isTauriRuntime()) {
          try {
            launchTrace("ui.memory", "查询系统推荐内存");
            const mem = await invoke<{ recommended_mb: number }>("get_system_memory");
            if (sessionAborted()) {
              return;
            }
            if (mem.recommended_mb > 0) {
              launchMaxMemory = String(mem.recommended_mb);
              updateConfig({ maxMemory: launchMaxMemory, autoMemory: true });
              launchTrace("ui.memory", "已应用自动内存", {
                recommendedMb: mem.recommended_mb,
              });
            }
          } catch {
            launchTraceWarn("ui.memory", "自动内存查询失败，使用已保存值", {
              maxMemory: launchMaxMemory,
            });
          }
        }

        if (sessionAborted()) {
          return;
        }

        statusHintRef.current = "launching";
        setStatus("launching");
        addPendingOrSelectedLog(
          "info",
          t("launch.provider.launchVersionVersionName", { versionName: merged.versionName }),
        );
        addPendingOrSelectedLog(
          "info",
          t("launch.provider.playerName", { name: launchProfile.name }),
        );
        addPendingOrSelectedLog(
          "info",
          t("launch.provider.maximumMemoryMaxMemoryMb", { maxMemory: launchMaxMemory }) +
            (merged.autoMemory !== false ? ` (${t("launch.config.autoLabel")})` : ""),
        );

        if (merged.loadType !== "0") {
          addPendingOrSelectedLog(
            "info",
            t("launch.provider.loaderLoadName", { loadName: merged.loadName }),
          );
        }

        const isYggdrasilAccount =
          launchProfile.authType === "littleskin" ||
          launchProfile.authType === "third_party";
        const accountAuthToken =
          launchProfile.authType === "offline"
            ? "0"
            : microsoftAccessToken ?? launchProfile.accessToken ?? "";
        const accountYggdrasilApi = isYggdrasilAccount
          ? launchProfile.yggdrasilUrl || merged.yggdrasilApi || ""
          : "";

        launchTrace("ui.invoke", "调用 launch_game", {
          minecraftPath: merged.minecraftPath,
          javaPath: merged.javaPath,
          javaAuto: isAutoJavaSelection(merged.javaPath),
          versionName: merged.versionName,
          maxMemory: launchMaxMemory,
          loadType: merged.loadType,
          loadName: merged.loadName,
          authType: launchProfile.authType,
          hasAuthToken: accountAuthToken.length > 0,
          authTokenLen: accountAuthToken.length,
          hasYggdrasil: accountYggdrasilApi.length > 0,
          processPriority: merged.processPriority || "medium",
        });

        const result = await invoke<string>("launch_game", {
          minecraftPath: merged.minecraftPath,
          javaPath: merged.javaPath,
          wrapperPath: merged.wrapperPath,
          maxMemory: launchMaxMemory,
          versionName: merged.versionName,
          minecraftVersion: merged.minecraftVersion,
          playerName: merged.playerName || launchProfile.name,
          authToken: accountAuthToken,
          uuid: merged.uuid || launchProfile.uuid || launchProfile.id,
          authlibInjectorPath: merged.authlibInjectorPath,
          yggdrasilApi: accountYggdrasilApi,
          prefetchedData: accountYggdrasilApi ? merged.prefetchedData : "",
          loadType: merged.loadType,
          loadName: merged.loadName,
          windowWidth: merged.windowWidth || "873",
          windowHeight: merged.windowHeight || "486",
          customJvmArgs: merged.customJvmArgs || "",
          processPriority: merged.processPriority || "medium",
          extraGameArgs:
            merged.extraGameArgs && merged.extraGameArgs.length > 0
              ? merged.extraGameArgs
              : null,
        });

        launchTrace("ui.invoke", "launch_game 返回成功", {
          commandPreviewLen: result.length,
        });

        if (sessionAborted()) {
          try {
            await invoke<string>("kill_game_process", { pid: null });
          } catch {
            /* process may not be registered yet */
          }
          return;
        }

        setLastCommandArgs(result);
        // invoke 成功后立即恢复就绪，可再次启动；进程列表由后续事件维护
        syncLaunchInFlight(false);
        statusHintRef.current = null;
        syncStatus(instancesRef.current);
        addPendingOrSelectedLog("info", t("launch.provider.gameLaunched"));
      } catch (err) {
        if (sessionAborted()) {
          return;
        }
        const raw = err instanceof Error ? err.message : String(err);
        const msg = raw.includes("模组正在更新")
          ? t("launch.provider.modUpdateInProgress")
          : raw;
        launchTraceError("ui.invoke", "launch_game 失败", { error: msg });
        failLaunchUi(msg);
        addPendingOrSelectedLog("error", `${t("launch.provider.launchFailed")}: ${msg}`);
      }
    },
    [
      config,
      profiles,
      selectedProfile,
      addPendingOrSelectedLog,
      t,
      updateConfig,
      beginLaunchUi,
      failLaunchUi,
      syncStatus,
      prepareMicrosoftAccountForLaunch,
      abortLaunchUi,
      showLaunchValidationNotice,
    ],
  );

  const generateReport = useCallback<() => LaunchAnalysisReport>(
    () => {
      const isLive =
        status === "running" ||
        status === "launching" ||
        status === "preparing" ||
        runningInstances.length > 0;

      let reportLogs = logs;
      let startedAt = launchStartedAt;
      let endedAt = launchEndedAt;
      let exitCode = lastLaunchOutcome === "cancelled" ? null : lastExitCode;
      let launchParameters = lastCommandArgs ?? undefined;
      let reportFileName: string | null | undefined;
      let finalStatus: LaunchAnalysisReport["finalStatus"];

      if (isLive) {
        const pid = selectedLogPid ?? runningInstances[runningInstances.length - 1]?.pid;
        if (pid != null && fullLogsByPidRef.current[pid]?.length) {
          reportLogs = fullLogsByPidRef.current[pid]!;
        }
        finalStatus = status === "running" ? "running" : "in_progress";
        endedAt = null;
      } else if (lastCompletedSession) {
        reportLogs = lastCompletedSession.logs;
        startedAt = lastCompletedSession.startedAt;
        endedAt = lastCompletedSession.endedAt;
        exitCode = lastCompletedSession.exitCode;
        launchParameters = lastCompletedSession.launchParameters ?? undefined;
        reportFileName = lastCompletedSession.reportFileName;
        finalStatus = lastCompletedSession.status;
      } else if (lastLaunchOutcome === "cancelled") {
        finalStatus = "cancelled";
      } else if (status === "error") {
        finalStatus = "error";
      } else if (status === "stopped") {
        finalStatus = "stopped";
      } else {
        finalStatus = "idle";
      }

      const liveDurationMs =
        isLive && startedAt != null ? Date.now() - startedAt : null;

      const report = analyzeLaunchLogs(reportLogs, {
        language,
        startedAt,
        endedAt: isLive ? Date.now() : endedAt,
        exitCode,
        finalStatus,
        accountType: selectedProfile?.authType,
      });
      return {
        ...report,
        // Keep endedAt null while live so the dialog can tick duration.
        endedAt: isLive ? null : report.endedAt,
        totalDurationMs: isLive
          ? liveDurationMs
          : report.totalDurationMs,
        finalStatus,
        launchParameters,
        reportLogs,
        reportFileName,
      };
    },
    [
      logs,
      language,
      launchStartedAt,
      launchEndedAt,
      lastExitCode,
      lastLaunchOutcome,
      status,
      selectedProfile,
      lastCommandArgs,
      lastCompletedSession,
      runningInstances,
      selectedLogPid,
    ],
  );

  const exportLaunchReport = useCallback(
    async (destPath: string) => {
      try {
        const report = generateReport();
        const reportFileName =
          report.reportFileName ?? lastCompletedSession?.reportFileName ?? null;
        if (reportFileName) {
          return await invoke<string>("export_game_launch_report", {
            fileName: reportFileName,
            destPath,
          });
        }
        const reportJson = JSON.stringify(report, null, 2);
        const sourceLogs = report.reportLogs?.length ? report.reportLogs : logs;
        const consoleLogs = sourceLogs
          .map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] ${l.message}`)
          .join("\n");
        return await invoke<string>("export_launch_report", {
          minecraftPath: config.minecraftPath,
          versionName: config.versionName,
          launchParameters: lastCommandArgs ?? "",
          accountType: selectedProfile?.authType ?? "offline",
          reportJson,
          consoleLogs,
          destPath,
        });
      } catch (err) {
        console.error("导出启动报告失败:", err);
        throw err;
      }
    },
    [
      config,
      lastCommandArgs,
      selectedProfile,
      generateReport,
      logs,
      lastCompletedSession,
    ],
  );

  return (
    <LaunchContext.Provider
      value={{
        config,
        updateConfig,
        status,
        logs,
        logsByPid,
        selectedLogPid,
        setSelectedLogPid,
        runningInstances,
        errorMessage,
        launchGame,
        cancelLaunch,
        clearLogs,
        lastCommandArgs,
        lastLaunchTime,
        configLoaded,
        gameDirChoicePrompt,
        submitGameDirChoice,
        progress,
        launchStartedAt,
        launchEndedAt,
        lastExitCode,
        lastCompletedSession,
        generateReport,
        exportLaunchReport,
      }}
    >
      {children}
    </LaunchContext.Provider>
  );
}
