"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AnimatePresence,
  motion,
  useIsPresent,
  type Variants,
} from "framer-motion";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CheckCircle2, Loader2, X } from "lucide-react";

/** 独立浮层挂载点：不参与 body flex，也不受页面 transform/主题壳影响。 */
const CORNER_NOTICE_ROOT_ID = "oxl-corner-notice-root";

function ensureCornerNoticeRoot(): HTMLElement {
  let root = document.getElementById(CORNER_NOTICE_ROOT_ID);
  if (!root) {
    root = document.createElement("div");
    root.id = CORNER_NOTICE_ROOT_ID;
    // 关键定位用内联样式锁定，避免 Tailwind 类冲突再次落入文档流。
    Object.assign(root.style, {
      position: "fixed",
      inset: "0",
      zIndex: "200",
      pointerEvents: "none",
      display: "block",
      margin: "0",
      padding: "0",
      overflow: "visible",
      isolation: "isolate",
    });
    document.body.appendChild(root);
  }
  return root;
}

/** 启动器统一右下角通知（独立渲染层，切换页面不丢失）。 */
export type CornerNoticeVariant = "info" | "success" | "error";

export interface CornerNoticeItem {
  id: string;
  message: string;
  variant: CornerNoticeVariant;
  loading?: boolean;
  durationMs?: number;
}

export interface PushCornerNoticeInput {
  id?: string;
  message: string;
  variant: CornerNoticeVariant;
  loading?: boolean;
  /** 自动关闭毫秒；loading 中忽略。默认 5000。 */
  durationMs?: number;
}

interface CornerNoticeContextValue {
  pushNotice: (input: PushCornerNoticeInput) => string;
  dismissNotice: (id: string) => void;
}

const CornerNoticeContext = createContext<CornerNoticeContextValue | null>(null);

const DEFAULT_DISMISS_MS = 5000;

/** 堆叠项：key 每次推送都唯一，重复内容也作为新项追加到底部。 */
interface CornerNoticeSlot {
  key: string;
  notice: CornerNoticeItem;
  /** 被重复项顶替：先钉在原位脱离文档流，再像手动关闭一样淡出 */
  replaced?: boolean;
  /** 等待被顶替的旧项脱离文档流后再显示，避免上方通知被先顶起再落回 */
  pending?: boolean;
}

/** 卡片自下而上浮入 */
const cornerNoticeFloatUp: Variants = {
  initial: { opacity: 0, y: 36, scale: 0.98 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.32, ease: [0.22, 1, 0.36, 1] },
  },
};

const cornerNoticeEase = [0.4, 0, 0.2, 1] as const;

const noop = () => {};

const cornerNoticeFadeOut = {
  opacity: { duration: 0.16, ease: "easeOut" },
  scale: { duration: 0.22, ease: cornerNoticeEase },
} as const;

/** 关闭：淡出与高度收起同时进行，上方通知随之连贯下移；被顶替时已脱离文档流，只淡出 */
const cornerNoticeSlotVariants: Variants = {
  present: { opacity: 1, scale: 1, height: "auto", paddingTop: 6 },
  exit: {
    opacity: 0,
    scale: 0.97,
    height: 0,
    paddingTop: 0,
    transition: {
      ...cornerNoticeFadeOut,
      height: { duration: 0.24, ease: cornerNoticeEase },
      paddingTop: { duration: 0.24, ease: cornerNoticeEase },
    },
  },
  replaced: {
    opacity: 0,
    scale: 0.97,
    transition: cornerNoticeFadeOut,
  },
};

const cornerNoticeLayoutTransition = {
  type: "spring" as const,
  stiffness: 420,
  damping: 32,
  mass: 0.8,
};

const variantClasses: Record<CornerNoticeVariant, string> = {
  info:
    "border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-900 dark:text-blue-100",
  success:
    "border-green-500 bg-green-50 dark:bg-green-950/40 text-green-900 dark:text-green-100",
  error:
    "border-red-500 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-100",
};

const dismissButtonClasses: Record<CornerNoticeVariant, string> = {
  info:
    "text-blue-700 hover:bg-blue-100 hover:text-blue-900 dark:text-blue-200 dark:hover:bg-blue-900/50",
  success:
    "text-green-700 hover:bg-green-100 hover:text-green-900 dark:text-green-200 dark:hover:bg-green-900/50",
  error:
    "text-red-700 hover:bg-red-100 hover:text-red-900 dark:text-red-200 dark:hover:bg-red-900/50",
};

function NoticeSlot({
  slot,
  onDismiss,
  onReplaced,
}: {
  slot: CornerNoticeSlot;
  onDismiss: (key: string) => void;
  onReplaced: (key: string) => void;
}) {
  const { key, notice, replaced, pending } = slot;
  const isPresent = useIsPresent();
  const interactive = isPresent && !replaced && !pending;
  const ref = useRef<HTMLDivElement>(null);

  // 绘制前钉住：按到容器底部的距离绝对定位（新项此时仍 display:none，不影响测量）
  useLayoutEffect(() => {
    const el = ref.current;
    if (!replaced || !el) return;
    const container = el.offsetParent as HTMLElement | null;
    const bottom = container
      ? container.clientHeight - el.offsetTop - el.offsetHeight
      : 0;
    Object.assign(el.style, {
      position: "absolute",
      right: "0px",
      bottom: `${bottom}px`,
    });
    onReplaced(key);
  }, [replaced, key, onReplaced]);

  useEffect(() => {
    if (!interactive || notice.loading) return;
    const ms = notice.durationMs ?? DEFAULT_DISMISS_MS;
    if (ms <= 0) return;
    const timer = window.setTimeout(() => onDismiss(key), ms);
    return () => window.clearTimeout(timer);
  }, [interactive, key, notice.loading, notice.durationMs, onDismiss]);

  return (
    <motion.div
      ref={ref}
      layout="position"
      variants={cornerNoticeSlotVariants}
      initial="present"
      animate="present"
      exit={replaced ? "replaced" : "exit"}
      transition={{ layout: cornerNoticeLayoutTransition }}
      // 有 onUpdate 时 framer-motion 不走 WAAPI；WAAPI 跑 opacity 结束后会回闪一帧 opacity:1
      onUpdate={noop}
      className={cn(
        // justify-end：收起高度时卡片贴底原地淡出，不随槽位顶部下移
        "pointer-events-none flex w-80 origin-bottom flex-col items-end justify-end",
        pending && "hidden"
      )}
      inert={!interactive}
    >
      <NoticeCard
        notice={notice}
        interactive={interactive}
        onDismiss={() => onDismiss(key)}
      />
    </motion.div>
  );
}

function NoticeCard({
  notice,
  interactive,
  onDismiss,
}: {
  notice: CornerNoticeItem;
  interactive: boolean;
  onDismiss: () => void;
}) {
  return (
    <motion.div
      variants={cornerNoticeFloatUp}
      initial="initial"
      animate="animate"
      className={cn(
        "flex w-80 items-center gap-1.5 rounded-md border-2 px-2 py-1 text-xs shadow-lg",
        interactive ? "pointer-events-auto" : "pointer-events-none",
        variantClasses[notice.variant]
      )}
    >
      {notice.loading ? (
        <Loader2 className="size-3 shrink-0 animate-spin" />
      ) : notice.variant === "success" ? (
        <CheckCircle2 className="size-3 shrink-0 text-green-600 dark:text-green-400" />
      ) : null}
      <p className="min-w-0 flex-1 leading-none">{notice.message}</p>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className={cn("-mr-0.5 size-3.5 shrink-0", dismissButtonClasses[notice.variant])}
        onClick={onDismiss}
        aria-label="Dismiss"
      >
        <X className="size-2.5" />
      </Button>
    </motion.div>
  );
}

function CornerNoticeHost({
  slots,
  dismissByKey,
  finishReplace,
}: {
  slots: CornerNoticeSlot[];
  dismissByKey: (key: string) => void;
  finishReplace: (key: string) => void;
}) {
  const [root, setRoot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setRoot(ensureCornerNoticeRoot());
  }, []);

  if (!root) return null;

  return createPortal(
    <div
      className="pointer-events-none absolute bottom-4 right-4 flex flex-col items-end justify-end"
      aria-live="polite"
    >
      {/* 数组末尾是最新：总是贴底出现，旧项 layout 上移 */}
      <AnimatePresence initial={false}>
        {slots.map((slot) => (
          <NoticeSlot
            key={slot.key}
            slot={slot}
            onDismiss={dismissByKey}
            onReplaced={finishReplace}
          />
        ))}
      </AnimatePresence>
    </div>,
    root
  );
}

export function CornerNoticeProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [slots, setSlots] = useState<CornerNoticeSlot[]>([]);
  const idPrefix = useId();
  const idCounterRef = useRef(0);
  const dismissNotice = useCallback((id: string) => {
    setSlots((prev) => prev.filter((s) => s.notice.id !== id));
  }, []);

  const dismissByKey = useCallback((key: string) => {
    setSlots((prev) => prev.filter((s) => s.key !== key));
  }, []);

  const finishReplace = useCallback((key: string) => {
    setSlots((prev) => {
      const next = prev.filter((s) => s.key !== key);
      if (next.some((s) => s.replaced)) return next;
      return next.map((s) => (s.pending ? { ...s, pending: false } : s));
    });
  }, []);

  const pushNotice = useCallback(
    (input: PushCornerNoticeInput): string => {
      const seq = ++idCounterRef.current;
      const id = input.id ?? `${idPrefix}-notice-${seq}`;
      const item: CornerNoticeItem = {
        id,
        message: input.message,
        variant: input.variant,
        loading: input.loading,
        durationMs: input.durationMs,
      };
      setSlots((prev) => {
        // 同内容（或同 id）的旧项被顶替淡出，新项总是追加到最下方
        let hasReplaced = false;
        const next: CornerNoticeSlot[] = [];
        for (const s of prev) {
          if (s.notice.id !== id && s.notice.message !== item.message) {
            next.push(s);
          } else if (!s.pending) {
            hasReplaced = true;
            next.push({ ...s, replaced: true });
          }
        }
        next.push({
          key: `${idPrefix}-slot-${seq}`,
          notice: item,
          pending: hasReplaced || next.some((s) => s.pending),
        });
        return next;
      });
      return id;
    },
    [idPrefix]
  );

  const contextValue = useMemo(
    () => ({ pushNotice, dismissNotice }),
    [pushNotice, dismissNotice]
  );

  useEffect(() => {
    const w = window as Window & { __rt_toast?: (value: string) => void };
    const previous = w.__rt_toast;
    w.__rt_toast = (message: string) => {
      const text = String(message ?? "").trim();
      if (!text) return;
      pushNotice({ message: text, variant: "info" });
    };
    return () => {
      if (w.__rt_toast && previous) w.__rt_toast = previous;
      else delete w.__rt_toast;
    };
  }, [pushNotice]);

  return (
    <CornerNoticeContext.Provider value={contextValue}>
      {children}
      <CornerNoticeHost
        slots={slots}
        dismissByKey={dismissByKey}
        finishReplace={finishReplace}
      />
    </CornerNoticeContext.Provider>
  );
}

export function useCornerNotice() {
  const ctx = useContext(CornerNoticeContext);
  if (!ctx) {
    throw new Error("useCornerNotice must be used within CornerNoticeProvider");
  }
  return ctx;
}
