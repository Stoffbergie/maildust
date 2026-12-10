const PALETTE_THEMES = ["maildust", "grove", "ocean", "ember", "iris"] as const;
type PaletteTheme = (typeof PALETTE_THEMES)[number];

function isPaletteTheme(value: string | undefined): value is PaletteTheme {
  return value !== undefined && PALETTE_THEMES.some((theme) => theme === value);
}

export function initPaletteDemo() {
  const preview = document.getElementById("palette-preview");
  const filterInput = document.getElementById("palette-filter") as HTMLInputElement | null;
  const rows = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-cmd-action]"));
  const themeButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-preview-theme]"),
  );
  const quickButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-palette-quick]"),
  );
  const otpRowHint = document.getElementById("palette-otp-hint");
  const otpQuickLabel = document.getElementById("palette-otp-label");
  const statusEl = document.getElementById("palette-status");
  const inboxRows = Array.from(document.querySelectorAll<HTMLElement>("[data-mock-thread]"));
  const settledBadge = document.getElementById("palette-settled-state");

  if (!preview) {
    return;
  }

  let otpTimer = 0;
  let settled = false;

  function announce(message: string) {
    if (statusEl) {
      statusEl.textContent = message;
    }
  }

  function setPreviewTheme(theme: PaletteTheme) {
    preview!.dataset.paletteTheme = theme;
    for (const button of themeButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.previewTheme === theme));
    }
    const label = theme.charAt(0).toUpperCase() + theme.slice(1);
    announce(`Theme switched to ${label}`);
  }

  function runAction(action: string) {
    if (action.startsWith("theme:")) {
      const theme = action.slice(6);
      if (isPaletteTheme(theme)) {
        setPreviewTheme(theme);
      }
      return;
    }
    if (action === "otp") {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText("482910").catch(() => undefined);
      }
      if (otpRowHint) otpRowHint.textContent = "Copied 482910";
      if (otpQuickLabel) otpQuickLabel.textContent = "Copied 482910";
      announce("Copied verification code 482910");
      window.clearTimeout(otpTimer);
      otpTimer = window.setTimeout(() => {
        if (otpRowHint) otpRowHint.textContent = "Y";
        if (otpQuickLabel) otpQuickLabel.textContent = "Copy code";
      }, 1800);
      return;
    }
    if (action === "settle") {
      settled = !settled;
      for (const row of inboxRows) {
        row.hidden = settled && row.dataset.mockThread === "older";
      }
      if (settledBadge) {
        settledBadge.textContent = settled ? "1 flagged · 3 settled" : "4 unread";
      }
      announce(settled ? "Settled older mail locally" : "Restored inbox preview");
    }
  }

  for (const button of themeButtons) {
    button.addEventListener("click", () => {
      const theme = button.dataset.previewTheme;
      if (isPaletteTheme(theme)) {
        setPreviewTheme(theme);
      }
    });
  }

  for (const row of rows) {
    row.addEventListener("click", () => {
      const action = row.dataset.cmdAction;
      if (action) {
        runAction(action);
      }
    });
  }

  for (const button of quickButtons) {
    button.addEventListener("click", () => {
      const action = button.dataset.paletteQuick;
      if (action) {
        runAction(action);
      }
    });
  }

  filterInput?.addEventListener("input", () => {
    const query = filterInput.value.trim().toLowerCase();
    for (const row of rows) {
      const haystack = (row.dataset.cmdSearch ?? row.textContent ?? "").toLowerCase();
      row.hidden = query.length > 0 && !haystack.includes(query);
    }
  });
}
