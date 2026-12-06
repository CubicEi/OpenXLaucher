import { useEffect, type RefObject } from "react";

/** Quick ease-out scroll between home snap pages (CSS snap alone can feel floaty). */
const SNAP_DURATION_MS = 160;
const WHEEL_THRESHOLD = 48;
const SNAP_PAGE_SELECTOR = ":scope > .snap-start";

function easeOutCubic(t: number) {
  return 1 - (1 - t) ** 3;
}

export function useHomePageSnap(
  containerRef: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const getPages = () =>
      Array.from(root.querySelectorAll<HTMLElement>(SNAP_PAGE_SELECTOR));

    let animating = false;
    let wheelAccum = 0;
    let wheelResetTimer: ReturnType<typeof setTimeout> | undefined;

    const animateScrollTo = (targetTop: number) => {
      const start = root.scrollTop;
      const distance = targetTop - start;
      if (Math.abs(distance) < 2) return;

      animating = true;
      const started = performance.now();

      const frame = (now: number) => {
        const progress = Math.min(1, (now - started) / SNAP_DURATION_MS);
        root.scrollTop = start + distance * easeOutCubic(progress);
        if (progress < 1) {
          requestAnimationFrame(frame);
        } else {
          animating = false;
        }
      };
      requestAnimationFrame(frame);
    };

    const snapToPage = (index: number) => {
      const pages = getPages();
      const page = pages[Math.max(0, Math.min(index, pages.length - 1))];
      if (page) animateScrollTo(page.offsetTop);
    };

    const snapNearestIfBetweenPages = () => {
      if (animating) return;
      const pages = getPages();
      if (pages.length < 2) return;

      const [page0, page1] = pages;
      const top0 = page0.offsetTop;
      const top1 = page1.offsetTop;
      const scrollTop = root.scrollTop;
      const gapStart = top0 + page0.offsetHeight * 0.92;
      const gapEnd = top1 - 8;

      if (scrollTop <= gapStart || scrollTop >= gapEnd) return;

      const mid = (top0 + top1) / 2;
      snapToPage(scrollTop < mid ? 0 : 1);
    };

    const onWheel = (event: WheelEvent) => {
      if (animating) {
        event.preventDefault();
        return;
      }

      const pages = getPages();
      if (pages.length < 2) return;

      const [page0, page1] = pages;
      const scrollTop = root.scrollTop;
      const top0 = page0.offsetTop;
      const top1 = page1.offsetTop;
      const gapStart = top0 + page0.offsetHeight * 0.88;
      const gapEnd = top1 + 32;
      const inGap =
        scrollTop > gapStart && scrollTop < top1 + page1.offsetHeight * 0.08;
      const atPage1 = scrollTop <= top0 + 40;
      const atPage2 = scrollTop >= top1 - 12 && scrollTop <= top1 + 40;

      wheelAccum += event.deltaY;
      if (wheelResetTimer) clearTimeout(wheelResetTimer);
      wheelResetTimer = setTimeout(() => {
        wheelAccum = 0;
      }, 140);

      const goingDown = wheelAccum >= WHEEL_THRESHOLD;
      const goingUp = wheelAccum <= -WHEEL_THRESHOLD;
      if (!goingDown && !goingUp) return;

      const shouldSnapDown =
        goingDown && (inGap || (atPage1 && scrollTop < gapEnd));
      const shouldSnapUp =
        goingUp && (inGap || (atPage2 && scrollTop > top0));

      if (!shouldSnapDown && !shouldSnapUp) return;

      event.preventDefault();
      wheelAccum = 0;
      snapToPage(shouldSnapDown ? 1 : 0);
    };

    const onScrollEnd = () => {
      snapNearestIfBetweenPages();
    };

    root.addEventListener("wheel", onWheel, { passive: false });
    root.addEventListener("scrollend", onScrollEnd);

    return () => {
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("scrollend", onScrollEnd);
      if (wheelResetTimer) clearTimeout(wheelResetTimer);
    };
  }, [containerRef]);
}