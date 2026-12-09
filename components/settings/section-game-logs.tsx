"use client";

import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileText, Loader2, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useI18n } from "@/components/i18n/use-i18n";
import { useCornerNotice } from "@/components/global/corner-notice";
import { isTauriRuntime } from "@/lib/tauri-runtime";

type GameLogSettings = {
  retentionDays: number;
};

const RETENTION_OPTIONS = [1, 7, 30, 0] as const;

export function GameLogsSection() {
  const { t } = useI18n();
  const { pushNotice } = useCornerNotice();
  const [settings, setSettings] = useState<GameLogSettings>({ retentionDays: 7 });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  const load = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await invoke<GameLogSettings>("get_game_log_settings");
      setSettings(next);
    } catch (error) {
      pushNotice({
        variant: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setLoading(false);
    }
  }, [pushNotice]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveRetention = async (retentionDays: number) => {
    if (!isTauriRuntime()) return;
    setSaving(true);
    try {
      const next = await invoke<GameLogSettings>("set_game_log_settings", {
        settings: { retentionDays },
      });
      setSettings(next);
      pushNotice({
        variant: "success",
        message: t("settings.gameLogs.saved"),
      });
    } catch (error) {
      pushNotice({
        variant: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const clearAll = async () => {
    if (!isTauriRuntime()) return;
    setClearing(true);
    try {
      const removed = await invoke<number>("clear_game_launch_logs");
      pushNotice({
        variant: "success",
        message: t("settings.gameLogs.cleared", { count: removed }),
      });
      setClearOpen(false);
    } catch (error) {
      pushNotice({
        variant: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card id="section-game-logs" className="scroll-mt-4">
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="size-4 text-primary" />
            {t("settings.gameLogs.title")}
          </CardTitle>
          <CardDescription className="mt-1 text-xs">
            {t("settings.gameLogs.description")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t("common.loading")}
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                <div className="space-y-1 min-w-0">
                  <Label className="text-sm font-medium">
                    {t("settings.gameLogs.retention")}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t("settings.gameLogs.retentionHint")}
                  </p>
                </div>
                <Select
                  value={String(settings.retentionDays)}
                  onValueChange={(value) => void saveRetention(Number(value))}
                  disabled={saving}
                >
                  <SelectTrigger className="w-[160px] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RETENTION_OPTIONS.map((days) => (
                      <SelectItem key={days} value={String(days)} className="text-xs">
                        {days === 0
                          ? t("settings.gameLogs.retentionNever")
                          : t("settings.gameLogs.retentionDays", { days })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                <div className="space-y-1 min-w-0">
                  <Label className="text-sm font-medium">
                    {t("settings.gameLogs.clearAll")}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t("settings.gameLogs.clearAllHint")}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setClearOpen(true)}
                >
                  <Trash2 className="size-3.5" />
                  {t("settings.gameLogs.clearAll")}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title={t("settings.gameLogs.clearConfirmTitle")}
        lockDismiss={clearing}
        actions={[
          {
            label: t("common.cancel"),
            variant: "outline",
            disabled: clearing,
            onClick: () => setClearOpen(false),
          },
          {
            label: t("settings.gameLogs.clearAll"),
            variant: "destructive",
            loading: clearing,
            onClick: () => void clearAll(),
          },
        ]}
      >
        {t("settings.gameLogs.clearConfirmDescription")}
      </ConfirmDialog>
    </div>
  );
}
