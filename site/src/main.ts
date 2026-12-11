type Theme = "dark" | "light";
type HeroMode = "video" | Theme;

const TAB_KEYS = ["cli", "mcp", "theme"] as const;
type TabKey = (typeof TAB_KEYS)[number];

function isTabKey(value: string | undefined): value is TabKey {
  return value !== undefined && TAB_KEYS.some((key) => key === value);
}

const root = document.documentElement;
const nav = document.getElementById("nav");
const navSentinel = document.getElementById("nav-sentinel");

if (nav && navSentinel) {
  new IntersectionObserver((entries) => {
    const latest = entries[entries.length - 1];
    if (latest) {
      nav.classList.toggle("scrolled", !latest.isIntersecting);
    }
  }).observe(navSentinel);
}

const themeToggle = document.getElementById("theme-toggle");
const heroStage = document.getElementById("hero-stage");
const heroModeButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-hero-mode]"),
);
const heroVideoWrap = document.getElementById("hero-video-wrap");
const heroVideo = document.getElementById("hero-video") as HTMLVideoElement | null;
const heroPlayBtn = document.getElementById("hero-video-play");
const heroMuteBtn = document.getElementById("hero-video-mute");
const heroDemoBtn = document.querySelector<HTMLButtonElement>('[data-hero-mode="video"]');
const themePictures = Array.from(document.querySelectorAll<HTMLElement>("[data-theme-picture]"));
const prefersReducedMotion =
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const saveData =
  (navigator as Navigator & { readonly connection?: { readonly saveData?: boolean } }).connection
    ?.saveData === true;
const deferVideoAutoplay = prefersReducedMotion || saveData;

let heroView: "video" | "screenshot" = deferVideoAutoplay ? "screenshot" : "video";
let videoFailed = Boolean(heroVideo?.error);
let pausedByUser = deferVideoAutoplay;
let pausedByScroll = false;

function currentTheme(): Theme {
  return root.dataset.theme === "light" ? "light" : "dark";
}

function syncHeroVideoControls() {
  if (!heroVideo || !heroVideoWrap) {
    return;
  }
  const paused = heroVideo.paused;
  heroVideoWrap.dataset.paused = String(paused);
  if (heroPlayBtn) {
    const label = paused ? "Play demo video" : "Pause demo video";
    heroPlayBtn.setAttribute("aria-label", label);
    heroPlayBtn.setAttribute("title", paused ? "Play" : "Pause");
  }
  if (heroMuteBtn) {
    const unmuted = !heroVideo.muted;
    heroMuteBtn.setAttribute("aria-pressed", String(unmuted));
    heroMuteBtn.setAttribute("title", unmuted ? "Sound on" : "Sound off");
  }
}

function disableHeroVideo() {
  videoFailed = true;
  if (heroDemoBtn) {
    heroDemoBtn.disabled = true;
  }
  syncHeroStage(currentTheme(), false);
}

function syncHeroStage(mode: HeroMode, autoplayVideo: boolean) {
  if (!heroStage) {
    return;
  }
  const resolvedMode: HeroMode = mode === "video" && videoFailed ? currentTheme() : mode;
  heroView = resolvedMode === "video" ? "video" : "screenshot";
  heroStage.dataset.heroView = heroView;
  heroStage.dataset.heroActive = resolvedMode;
  for (const button of heroModeButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.heroMode === resolvedMode));
  }
  if (heroVideo) {
    if (heroView === "video") {
      if (autoplayVideo && !pausedByUser) {
        heroVideo.play().catch(() => {
          syncHeroVideoControls();
        });
      }
    } else {
      heroVideo.pause();
    }
    syncHeroVideoControls();
  }
}

function syncThemeImages(next: Theme, animate: boolean) {
  for (const picture of themePictures) {
    const sources = Array.from(picture.querySelectorAll<HTMLSourceElement>("[data-theme-source]"));
    const img = picture.querySelector<HTMLImageElement>("[data-theme-img]");
    if (sources.length === 0 || !img) {
      continue;
    }

    let changed = false;
    for (const source of sources) {
      const nextMedia = source.dataset.themeSource === next ? "all" : "not all";
      if (source.media !== nextMedia) {
        changed = true;
        source.media = nextMedia;
      }
    }

    if (animate && changed) {
      img.classList.add("is-swapping");
      const clearSwap = () => {
        img.classList.remove("is-swapping");
      };
      img.addEventListener("load", clearSwap, { once: true });
      window.setTimeout(clearSwap, 260);
    }
  }
}

function applyTheme(next: Theme, persist: boolean) {
  root.dataset.theme = next;
  if (themeToggle) {
    const toggleLabel =
      next === "light" ? "Switch to dark appearance" : "Switch to light appearance";
    themeToggle.setAttribute("aria-label", toggleLabel);
    themeToggle.setAttribute("title", toggleLabel);
  }
  syncThemeImages(next, persist);
  if (heroView === "screenshot") {
    syncHeroStage(next, false);
  }
  if (persist) {
    try {
      localStorage.setItem("maildust-site-theme", next);
    } catch {
      return;
    }
  }
}

const initialTheme = currentTheme();
applyTheme(initialTheme, false);
if (videoFailed) {
  disableHeroVideo();
} else {
  syncHeroStage(heroView === "video" ? "video" : initialTheme, !deferVideoAutoplay);
}

themeToggle?.addEventListener("click", () => {
  applyTheme(currentTheme() === "light" ? "dark" : "light", true);
});

for (const button of heroModeButtons) {
  button.addEventListener("click", () => {
    const mode = button.dataset.heroMode;
    if (mode === "video") {
      if (videoFailed) {
        return;
      }
      pausedByUser = false;
      pausedByScroll = false;
      syncHeroStage("video", true);
      return;
    }
    const next: Theme = mode === "light" ? "light" : "dark";
    syncHeroStage(next, false);
    applyTheme(next, true);
  });
}

function toggleHeroPlay() {
  if (!heroVideo || videoFailed) {
    return;
  }
  if (heroVideo.paused) {
    pausedByUser = false;
    pausedByScroll = false;
    heroVideo.play().catch(() => {
      syncHeroVideoControls();
    });
  } else {
    pausedByUser = true;
    heroVideo.pause();
  }
  syncHeroVideoControls();
}

heroPlayBtn?.addEventListener("click", toggleHeroPlay);
heroVideo?.addEventListener("click", toggleHeroPlay);

heroMuteBtn?.addEventListener("click", () => {
  if (!heroVideo || videoFailed) {
    return;
  }
  heroVideo.muted = !heroVideo.muted;
  if (!heroVideo.muted && heroVideo.paused) {
    pausedByUser = false;
    heroVideo.play().catch(() => {
      syncHeroVideoControls();
    });
  }
  syncHeroVideoControls();
});

heroVideo?.addEventListener("play", syncHeroVideoControls);
heroVideo?.addEventListener("pause", syncHeroVideoControls);
heroVideo?.addEventListener("volumechange", syncHeroVideoControls);
heroVideo?.addEventListener("error", disableHeroVideo);

if (heroStage && heroVideo) {
  new IntersectionObserver(
    (entries) => {
      const latest = entries[entries.length - 1];
      if (!latest || heroView !== "video") {
        return;
      }
      if (!latest.isIntersecting) {
        if (!heroVideo.paused) {
          pausedByScroll = true;
          heroVideo.pause();
        }
      } else if (pausedByScroll && !pausedByUser) {
        pausedByScroll = false;
        heroVideo.play().catch(() => {
          syncHeroVideoControls();
        });
      }
    },
    { threshold: 0.2 },
  ).observe(heroStage);
}

const tabList = document.querySelector<HTMLElement>(".code-tabs");
const tabButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".code-tabs [data-tab]"),
);
const panels: Record<TabKey, HTMLElement | null> = {
  cli: document.getElementById("panel-cli"),
  mcp: document.getElementById("panel-mcp"),
  theme: document.getElementById("panel-theme"),
};
let activeTab: TabKey = "cli";

function activateTab(button: HTMLButtonElement, moveFocus: boolean) {
  const next = button.dataset.tab;
  if (!isTabKey(next)) {
    return;
  }
  activeTab = next;
  for (const item of tabButtons) {
    const selected = item === button;
    item.setAttribute("aria-selected", String(selected));
    item.tabIndex = selected ? 0 : -1;
  }
  for (const key of TAB_KEYS) {
    const panel = panels[key];
    if (panel) {
      panel.hidden = key !== activeTab;
    }
  }
  if (moveFocus) {
    button.focus();
  }
}

for (const button of tabButtons) {
  button.addEventListener("click", () => {
    activateTab(button, false);
  });
}

tabList?.addEventListener("keydown", (event) => {
  const index = tabButtons.indexOf(document.activeElement as HTMLButtonElement);
  if (index === -1) {
    return;
  }
  let nextIndex: number | null = null;
  if (event.key === "ArrowRight") {
    nextIndex = (index + 1) % tabButtons.length;
  } else if (event.key === "ArrowLeft") {
    nextIndex = (index - 1 + tabButtons.length) % tabButtons.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = tabButtons.length - 1;
  }
  if (nextIndex === null) {
    return;
  }
  event.preventDefault();
  const target = tabButtons[nextIndex];
  if (target) {
    activateTab(target, true);
  }
});

const copyButton = document.getElementById("copy-code-btn");
const copyStatus = document.getElementById("copy-status");
let copyReset: number | undefined;
let statusReset: number | undefined;

function writeClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

function announceCopy(message: string) {
  if (!copyStatus) {
    return;
  }
  copyStatus.textContent = message;
  window.clearTimeout(statusReset);
  statusReset = window.setTimeout(() => {
    copyStatus.textContent = "";
  }, 1600);
}

copyButton?.addEventListener("click", () => {
  const text = panels[activeTab]?.textContent ?? "";
  writeClipboard(text);
  copyButton.textContent = "Copied";
  announceCopy("Copied code snippet to clipboard");
  window.clearTimeout(copyReset);
  copyReset = window.setTimeout(() => {
    copyButton.textContent = "Copy";
  }, 1600);
});

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  let resetTimer: number | undefined;
  button.addEventListener("click", () => {
    const text = button.dataset.copy ?? "";
    const label = button.querySelector<HTMLElement>("[data-copy-label]");
    writeClipboard(text);
    if (label) {
      label.textContent = "Copied";
    }
    announceCopy(`Copied ${text} to clipboard`);
    window.clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => {
      if (label) {
        label.textContent = "Copy";
      }
    }, 1600);
  });
}
