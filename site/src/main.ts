type Theme = "dark" | "light";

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
const themeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-set-theme]"));
const themePictures = Array.from(document.querySelectorAll<HTMLElement>("[data-theme-picture]"));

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
  for (const button of themeButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.setTheme === next));
  }
  if (themeToggle) {
    const toggleLabel =
      next === "light" ? "Switch to dark appearance" : "Switch to light appearance";
    themeToggle.setAttribute("aria-label", toggleLabel);
    themeToggle.setAttribute("title", toggleLabel);
  }
  syncThemeImages(next, persist);
  if (persist) {
    try {
      localStorage.setItem("maildust-site-theme", next);
    } catch {
      return;
    }
  }
}

applyTheme(root.dataset.theme === "light" ? "light" : "dark", false);

themeToggle?.addEventListener("click", () => {
  applyTheme(root.dataset.theme === "light" ? "dark" : "light", true);
});

for (const button of themeButtons) {
  button.addEventListener("click", () => {
    const next = button.dataset.setTheme === "light" ? "light" : "dark";
    applyTheme(next, true);
  });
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

copyButton?.addEventListener("click", () => {
  const text = panels[activeTab]?.textContent ?? "";
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => undefined);
  }
  copyButton.textContent = "Copied";
  if (copyStatus) {
    copyStatus.textContent = "Copied code snippet to clipboard";
  }
  window.clearTimeout(copyReset);
  copyReset = window.setTimeout(() => {
    copyButton.textContent = "Copy";
    if (copyStatus) {
      copyStatus.textContent = "";
    }
  }, 1600);
});
