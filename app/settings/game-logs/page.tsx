"use client";

import { GameLogsSection } from "@/components/settings/section-game-logs";
import { PageEnterItem } from "@/components/layout/page-enter";

export default function SettingsGameLogsPage() {
  return (
    <PageEnterItem>
      <GameLogsSection />
    </PageEnterItem>
  );
}
