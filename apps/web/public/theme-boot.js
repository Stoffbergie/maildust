(() => {
  try {
    const key = "theme.paint";
    const desktop = window.maildustDesktop;
    let saved = null;
    if (desktop !== undefined) {
      saved = desktop.readUiState(key);
    } else {
      const raw = window.localStorage.getItem(`mailbridge:ui:${key}`);
      saved = raw === null ? null : JSON.parse(raw);
    }
    if (saved === null || typeof saved !== "object") return;
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    let appearance = saved.mode;
    if (appearance === "system") appearance = systemDark ? "dark" : "light";
    const paint = saved[appearance];
    if (paint === undefined || typeof paint.rule !== "string") return;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(paint.rule);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    document.documentElement.dataset.theme = paint.themeId;
    document.documentElement.dataset.appearance = paint.tone;
    document.documentElement.classList.toggle("dark", paint.tone === "dark");
    window.maildustBootPalette = sheet;
  } catch {}
})();
