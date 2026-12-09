"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowUp, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { XamlRenderer } from "@/components/custom-home/xaml-renderer";
import { customHomeImageBaseDir } from "@/components/custom-home/use-custom-home-content";
import { useI18n } from "@/components/i18n/use-i18n";
import {
  customHomeFetchHelp,
  homepageValueGetAll,
  type CustomHomeHelpResult,
} from "@/lib/custom-home/api";
import {
  replaceCustomHomeTags,
  type ReplaceTagContext,
} from "@/lib/custom-home/replace-tags";
import type { CustomHomeEvent } from "@/lib/custom-home/events";
import { fadeSlideUp, overlayFade } from "@/lib/motion";

export type IndependentPageEntry = {
  title: string;
  xaml: string;
  imageBaseDir?: string;
  source?: string;
};

export type IndependentEventDispatcher = (
  events: CustomHomeEvent[],
) => void | Promise<void>;

type IndependentPageContextValue = {
  stack: IndependentPageEntry[];
  loading: boolean;
  isOpen: boolean;
  openHelp: (pathOrUrl: string, replaceCtx?: ReplaceTagContext) => Promise<void>;
  close: () => void;
  back: () => void;
  /** Registered by HomeSecondPage so overlay XAML can reuse the same event bridge. */
  setEventDispatcher: (dispatcher: IndependentEventDispatcher | null) => void;
};

const IndependentPageContext = createContext<IndependentPageContextValue | null>(
  null,
);

function helpImageBaseDir(source: string | null | undefined): string | undefined {
  const raw = (source ?? "").trim();
  if (!raw) return undefined;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const path = url.pathname;
      const idx = path.lastIndexOf("/");
      url.pathname = idx >= 0 ? path.slice(0, idx + 1) : "/";
      url.search = "";
      url.hash = "";
      return url.toString();
    } catch {
      return undefined;
    }
  }
  return customHomeImageBaseDir(raw);
}

async function loadHelpEntry(
  pathOrUrl: string,
  replaceCtx?: ReplaceTagContext,
): Promise<IndependentPageEntry> {
  const result: CustomHomeHelpResult = await customHomeFetchHelp(pathOrUrl);
  const variables = await homepageValueGetAll();
  const xaml = replaceCtx
    ? replaceCustomHomeTags(result.xaml, { ...replaceCtx, variables })
    : result.xaml;
  return {
    title: result.title || pathOrUrl,
    xaml,
    source: result.source ?? undefined,
    imageBaseDir: helpImageBaseDir(result.source),
  };
}

export function IndependentPageProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<IndependentPageEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [eventDispatcher, setEventDispatcherState] =
    useState<IndependentEventDispatcher | null>(null);

  const openHelp = useCallback(
    async (pathOrUrl: string, replaceCtx?: ReplaceTagContext) => {
      const target = pathOrUrl.trim();
      if (!target) return;
      setLoading(true);
      try {
        const entry = await loadHelpEntry(target, replaceCtx);
        setStack((prev) => [...prev, entry]);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const close = useCallback(() => {
    setStack([]);
  }, []);

  const back = useCallback(() => {
    setStack((prev) => prev.slice(0, -1));
  }, []);

  const setEventDispatcher = useCallback(
    (dispatcher: IndependentEventDispatcher | null) => {
      setEventDispatcherState(() => dispatcher);
    },
    [],
  );

  const value = useMemo<IndependentPageContextValue>(
    () => ({
      stack,
      loading,
      openHelp,
      close,
      back,
      setEventDispatcher,
      isOpen: stack.length > 0 || loading,
    }),
    [stack, loading, openHelp, close, back, setEventDispatcher],
  );

  return (
    <IndependentPageContext.Provider value={value}>
      <div className="relative h-full min-h-0">
        {children}
        <IndependentPageOverlayInner
          eventDispatcher={eventDispatcher}
          stack={stack}
          loading={loading}
          isOpen={value.isOpen}
          back={back}
          close={close}
        />
      </div>
    </IndependentPageContext.Provider>
  );
}

export function useIndependentPage(): IndependentPageContextValue {
  const ctx = useContext(IndependentPageContext);
  if (!ctx) {
    throw new Error("useIndependentPage must be used within IndependentPageProvider");
  }
  return ctx;
}

export function useOptionalIndependentPage(): IndependentPageContextValue | null {
  return useContext(IndependentPageContext);
}

function IndependentBackToTopButton({
  scrollRef,
  pageKey,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  pageKey: string;
}) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setVisible(false);
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = 0;

    const update = () => {
      const { scrollTop, clientHeight, scrollHeight } = el;
      const tallEnough = scrollHeight > clientHeight * 3;
      const pastFirstScreen = scrollTop > clientHeight;
      setVisible(tallEnough && pastFirstScreen);
    };

    update();
    // Content may lay out after paint; recheck once the page settles.
    const raf = requestAnimationFrame(update);
    el.addEventListener("scroll", update, { passive: true });
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => update())
        : null;
    ro?.observe(el);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", update);
      ro?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [pageKey, scrollRef]);

  return (
    <AnimatePresence>
      {visible ? (
        <motion.button
          key="independent-back-to-top"
          type="button"
          className="absolute bottom-4 right-4 z-10 flex size-11 items-center justify-center rounded-full border border-border/60 bg-background/90 text-foreground shadow-md backdrop-blur-md transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t("home.customHome.independentBackToTop")}
          initial={{ opacity: 0, scale: 0 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0 }}
          transition={{ duration: 0.2, ease: [0.25, 1, 0.5, 1] }}
          onClick={() => {
            scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
          }}
        >
          <ArrowUp className="size-5" />
        </motion.button>
      ) : null}
    </AnimatePresence>
  );
}

function IndependentPageOverlayInner({
  eventDispatcher,
  stack,
  loading,
  isOpen,
  back,
  close,
}: {
  eventDispatcher: IndependentEventDispatcher | null;
  stack: IndependentPageEntry[];
  loading: boolean;
  isOpen: boolean;
  back: () => void;
  close: () => void;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const depth = stack.length;
  const current = depth > 0 ? stack[depth - 1] : undefined;
  const pageKey = current
    ? `page-${depth}-${current.source ?? current.title}`
    : loading
      ? "loading"
      : "empty";

  return (
    <AnimatePresence>
      {isOpen ? (
        <motion.div
          key="independent-shell"
          className="absolute inset-0 z-30 flex flex-col bg-background/40 backdrop-blur-2xl supports-[backdrop-filter]:bg-background/35"
          role="dialog"
          aria-modal="true"
          aria-label={current?.title || t("home.customHome.independentPage")}
          variants={overlayFade}
          initial="initial"
          animate="animate"
          exit="exit"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-border/40 bg-background/50 px-3 py-2 backdrop-blur-xl md:px-4">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 px-2"
              onClick={() => {
                if (stack.length > 1) back();
                else close();
              }}
            >
              <ArrowLeft className="size-4" />
              {t("home.customHome.independentBack")}
            </Button>
            <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
              {current?.title || t("home.customHome.independentPage")}
            </h2>
          </div>

          <div className="relative min-h-0 flex-1 overflow-hidden">
            <div
              ref={scrollRef}
              className="absolute inset-0 overflow-y-auto p-3 md:p-4"
            >
              <AnimatePresence mode="wait">
                <motion.div
                  key={pageKey}
                  variants={fadeSlideUp}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                >
                  {loading && !current ? (
                    <div className="flex h-full min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" />
                      {t("home.customHome.independentLoading")}
                    </div>
                  ) : current ? (
                    <div className="mx-auto w-full max-w-[1100px]">
                      {loading ? (
                        <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
                          <Loader2 className="size-3.5 animate-spin" />
                          {t("home.customHome.independentLoading")}
                        </div>
                      ) : null}
                      <XamlRenderer
                        xaml={current.xaml}
                        onEvents={eventDispatcher ?? undefined}
                        imageBaseDir={current.imageBaseDir}
                      />
                    </div>
                  ) : null}
                </motion.div>
              </AnimatePresence>
            </div>
            <IndependentBackToTopButton scrollRef={scrollRef} pageKey={pageKey} />
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
