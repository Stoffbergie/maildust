import { bindTablistKeys } from "./tablist";

const BENCH_KEYS = ["open", "inbox", "search", "memory"] as const;
type BenchKey = (typeof BENCH_KEYS)[number];

interface BenchmarkSpec {
  readonly maildustValue: string;
  readonly maildustNote: string;
  readonly maildustScale: number;
  readonly appleValue: string;
  readonly appleNote: string;
  readonly appleDurationMs: number;
  readonly speedup: string;
  readonly formatAppleTick: (progress: number) => string;
}

const BENCHMARKS: Record<BenchKey, BenchmarkSpec> = {
  open: {
    maildustValue: "0.05 ms",
    maildustNote: "Direct read from local .emlx",
    maildustScale: 0.012,
    appleValue: "1,567 ms",
    appleNote: "Same 116k store",
    appleDurationMs: 1567,
    speedup: "31,340× faster",
    formatAppleTick: (p) => `${Math.round(p * 1567).toLocaleString("en-US")} ms`,
  },
  inbox: {
    maildustValue: "9.0 ms",
    maildustNote: "100 threads · 0.5 ms SQLite query",
    maildustScale: 0.012,
    appleValue: ">15 s",
    appleNote: "Unified inbox",
    appleDurationMs: 2800,
    speedup: "1,600× faster",
    formatAppleTick: (p) => `${(p * 15).toFixed(1)} s`,
  },
  search: {
    maildustValue: "6–8 ms",
    maildustNote: "Subject search + HTML sanitise",
    maildustScale: 0.012,
    appleValue: ">15 s",
    appleNote: "Subject search (116k messages)",
    appleDurationMs: 2800,
    speedup: "2,000× faster",
    formatAppleTick: (p) => `${(p * 15).toFixed(1)} s`,
  },
  memory: {
    maildustValue: "203 MB",
    maildustNote: "99 MB Maildust + 104 MB windowless Mail (347 MB open)",
    maildustScale: 203 / 1080,
    appleValue: "1,080 MB",
    appleNote: "Apple Mail alone in background",
    appleDurationMs: 700,
    speedup: "5.3× less RAM",
    formatAppleTick: (p) => `${Math.round(p * 1080).toLocaleString("en-US")} MB`,
  },
};

function isBenchKey(value: string | undefined): value is BenchKey {
  return value !== undefined && BENCH_KEYS.some((key) => key === value);
}

export function initPerformanceRace() {
  const tabList = document.querySelector<HTMLElement>("[data-perf-tabs]");
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-perf-tab]"));
  const replayButton = document.getElementById("perf-replay");
  const maildustBar = document.getElementById("perf-bar-maildust");
  const appleBar = document.getElementById("perf-bar-apple");
  const maildustVal = document.getElementById("perf-val-maildust");
  const maildustNote = document.getElementById("perf-note-maildust");
  const appleVal = document.getElementById("perf-val-apple");
  const appleNote = document.getElementById("perf-note-apple");
  const speedupEl = document.getElementById("perf-speedup");
  const stage = document.getElementById("perf-stage");

  if (
    !maildustBar ||
    !appleBar ||
    !maildustVal ||
    !maildustNote ||
    !appleVal ||
    !appleNote ||
    !speedupEl
  ) {
    return;
  }

  let active: BenchKey = "open";
  let rafId = 0;

  const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function renderRace(key: BenchKey, animate: boolean) {
    window.cancelAnimationFrame(rafId);
    const spec = BENCHMARKS[key];
    maildustVal!.textContent = spec.maildustValue;
    maildustNote!.textContent = spec.maildustNote;
    appleNote!.textContent = spec.appleNote;
    speedupEl!.textContent = spec.speedup;

    if (!animate || prefersReducedMotion()) {
      maildustBar!.style.transform = `scaleX(${spec.maildustScale})`;
      appleBar!.style.transform = "scaleX(1)";
      appleVal!.textContent = spec.appleValue;
      return;
    }

    maildustBar!.style.transform = "scaleX(0)";
    appleBar!.style.transform = "scaleX(0)";
    appleVal!.textContent = spec.formatAppleTick(0);

    const start = performance.now();
    const step = (now: number) => {
      const elapsed = now - start;
      const maildustProgress = Math.min(1, elapsed / 60);
      const appleProgress = Math.min(1, elapsed / spec.appleDurationMs);
      maildustBar!.style.transform = `scaleX(${spec.maildustScale * maildustProgress})`;
      appleBar!.style.transform = `scaleX(${appleProgress})`;
      appleVal!.textContent =
        appleProgress >= 1 ? spec.appleValue : spec.formatAppleTick(appleProgress);
      if (appleProgress < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };
    rafId = window.requestAnimationFrame(step);
  }

  function selectTab(button: HTMLButtonElement, moveFocus: boolean) {
    const key = button.dataset.perfTab;
    if (!isBenchKey(key)) {
      return;
    }
    active = key;
    for (const item of tabs) {
      const selected = item === button;
      item.setAttribute("aria-selected", String(selected));
      item.tabIndex = selected ? 0 : -1;
    }
    if (moveFocus) {
      button.focus();
    }
    renderRace(active, true);
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      selectTab(tab, false);
    });
  }

  bindTablistKeys(tabList, tabs, (tab) => {
    selectTab(tab, true);
  });

  replayButton?.addEventListener("click", () => {
    renderRace(active, true);
  });

  renderRace(active, false);

  if (stage) {
    const observer = new IntersectionObserver(
      (entries) => {
        const latest = entries[entries.length - 1];
        if (latest?.isIntersecting) {
          renderRace(active, true);
          observer.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    observer.observe(stage);
  }
}
