"use client";

import { FileText } from "lucide-react";
import { useI18n } from "@/components/i18n/use-i18n";
import { CustomDownloadCard } from "@/components/tools/custom-download-card";

export default function ToolsPage() {
  const { t } = useI18n();

  return (
    <div className="flex flex-col h-full bg-background overflow-y-auto">
      <div className="shrink-0 border-b border-border p-4">
        <div className="flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-xl bg-primary/10">
            <FileText className="size-5 text-primary" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-none">{t("tools.tools")}</h1>
            <p className="mt-1 text-xs text-muted-foreground">{t("tools.subtitle")}</p>
          </div>
        </div>
      </div>

      <div className="flex-1 p-4 md:p-6">
        <div className="max-w-4xl mx-auto space-y-6">
          <CustomDownloadCard />
        </div>
      </div>
    </div>
  );
}
