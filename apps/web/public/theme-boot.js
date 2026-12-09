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
    const adopted = [...document.adoptedStyleSheets, sheet];
    if (typeof paint.sanitizedCss === "string" && paint.sanitizedCss !== "") {
      const cssSheet = new CSSStyleSheet();
      cssSheet.replaceSync(paint.sanitizedCss);
      adopted.push(cssSheet);
      window.maildustBootThemeCss = cssSheet;
    }
    document.adoptedStyleSheets = adopted;
    const root = document.documentElement;
    root.dataset.theme = paint.themeId;
    root.dataset.appearance = paint.tone;
    root.classList.toggle("dark", paint.tone === "dark");
    if (
      desktop !== undefined &&
      typeof paint.background === "string" &&
      typeof paint.themeId === "string"
    ) {
      const socketUrl = desktop.getServerConnection()?.socketUrl;
      if (typeof socketUrl === "string") {
        const bgUrl = new URL(socketUrl);
        bgUrl.protocol = bgUrl.protocol === "wss:" ? "https:" : "http:";
        bgUrl.pathname = "/theme-background";
        bgUrl.searchParams.set("theme", paint.themeId);
        bgUrl.searchParams.set("v", paint.background);
        root.style.setProperty("--theme-background-image", `url("${bgUrl.toString()}")`);
      }
    }
    window.maildustBootPalette = sheet;
  } catch {}
})();
