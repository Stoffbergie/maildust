import { initAgentsDemo } from "./demos/agents.ts";
import { initArchitectureDemo } from "./demos/architecture.ts";
import { initPaletteDemo } from "./demos/palette.ts";
import { initPerformanceRace } from "./demos/performance.ts";
import { initReplyDemo } from "./demos/reply.ts";

type Theme = "dark" | "light";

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

initPerformanceRace();
initReplyDemo();
initPaletteDemo();
initAgentsDemo();
initArchitectureDemo();
