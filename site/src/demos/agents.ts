import { bindTablistKeys } from "./tablist";

const CAPABILITY_KEYS = ["read", "organise", "draft", "send", "appearance"] as const;
type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

const VIEW_TABS = ["cli", "mcp"] as const;
type ViewTab = (typeof VIEW_TABS)[number];

interface LinePart {
  readonly text: string;
  readonly cls?: "tok-dim" | "tok-hi" | "tok-flag";
}

const CAPABILITY_EXAMPLES: Record<CapabilityKey, ReadonlyArray<ReadonlyArray<LinePart>>> = {
  read: [
    [
      { text: "maildust", cls: "tok-hi" },
      { text: " search " },
      { text: "'lease renewal'", cls: "tok-flag" },
    ],
    [{ text: "→ 2 threads in 2.3 ms (2.9 MB peak)", cls: "tok-dim" }],
  ],
  organise: [
    [
      { text: "maildust", cls: "tok-hi" },
      { text: " update c7k2mzq4wde " },
      { text: "--action ", cls: "tok-flag" },
      { text: "settle --dry-run" },
    ],
    [{ text: "→ dry-run: would settle 1 thread (undo: u_9f2a)", cls: "tok-dim" }],
  ],
  draft: [
    [
      { text: "maildust", cls: "tok-hi" },
      { text: " draft reply " },
      { text: "--conversation ", cls: "tok-flag" },
      { text: "c7k2mzq4wde " },
      { text: "--body ", cls: "tok-flag" },
      { text: "'Looks good.'" },
    ],
    [{ text: "→ opened reply in Maildust for review", cls: "tok-dim" }],
  ],
  send: [
    [
      { text: "maildust", cls: "tok-hi" },
      { text: " send reply " },
      { text: "--conversation ", cls: "tok-flag" },
      { text: "c7k2mzq4wde " },
      { text: "--body ", cls: "tok-flag" },
      { text: "'Looks good.' " },
      { text: "--idempotency-key ", cls: "tok-flag" },
      { text: "lease-1" },
    ],
    [{ text: "→ queued in 5 s outbox (undo: u_41e)", cls: "tok-dim" }],
  ],
  appearance: [
    [
      { text: "maildust", cls: "tok-hi" },
      { text: " choose-theme " },
      { text: "--theme ", cls: "tok-flag" },
      { text: "ocean" },
    ],
    [{ text: "→ ok: theme switched live", cls: "tok-dim" }],
  ],
};

function isCapabilityKey(value: string | undefined): value is CapabilityKey {
  return value !== undefined && CAPABILITY_KEYS.some((key) => key === value);
}

function isViewTab(value: string | undefined): value is ViewTab {
  return value !== undefined && VIEW_TABS.some((tab) => tab === value);
}

function renderLines(container: HTMLElement, lines: ReadonlyArray<ReadonlyArray<LinePart>>) {
  const fragment = document.createDocumentFragment();
  lines.forEach((parts, index) => {
    for (const part of parts) {
      if (part.cls) {
        const span = document.createElement("span");
        span.className = part.cls;
        span.textContent = part.text;
        fragment.appendChild(span);
      } else {
        fragment.appendChild(document.createTextNode(part.text));
      }
    }
    if (index < lines.length - 1) {
      fragment.appendChild(document.createTextNode("\n"));
    }
  });
  container.replaceChildren(fragment);
}

export function initAgentsDemo() {
  const capButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-cap]"));
  const runtimeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-runtime]"));
  const presetButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-agent-preset]"),
  );
  const tabList = document.querySelector<HTMLElement>(".code-tabs");
  const tabButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".code-tabs [data-tab]"),
  );
  const cliPanel = document.getElementById("panel-cli");
  const mcpPanel = document.getElementById("panel-mcp");
  const copyButton = document.getElementById("copy-code-btn");
  const copyStatus = document.getElementById("copy-status");
  const scopeSummary = document.getElementById("agent-scope-summary");

  if (!cliPanel || !mcpPanel) {
    return;
  }

  const panels = { cli: cliPanel, mcp: mcpPanel };
  const caps = new Set<CapabilityKey>(["read", "organise"]);
  let runtime: "app" | "helper" = "helper";
  let activeTab: ViewTab = "cli";
  let copyReset: number | undefined;

  function updateTerminal() {
    const activeCaps = CAPABILITY_KEYS.filter((key) => caps.has(key));

    if (scopeSummary) {
      const runtimeLabel =
        runtime === "helper" ? "Helper.app · 1.0 MB · 0 MB idle" : "Maildust.app · 127.0.0.1";
      scopeSummary.textContent = `${runtimeLabel} · ${activeCaps.length} ${activeCaps.length === 1 ? "group" : "groups"}`;
    }

    const lines: Array<ReadonlyArray<LinePart>> = [
      [
        {
          text:
            runtime === "helper"
              ? "# Standalone Maildust Helper.app (1.0 MB, no Electron, 0 MB idle)"
              : "# Paired with Maildust.app over loopback 127.0.0.1",
          cls: "tok-dim",
        },
      ],
    ];

    if (activeCaps.length === 0) {
      lines.push(
        [],
        [{ text: "# No capability groups selected", cls: "tok-dim" }],
        [{ text: "maildust", cls: "tok-hi" }, { text: " status" }],
        [{ text: "→ enable at least one group on the left to build a token", cls: "tok-dim" }],
      );
      renderLines(panels.cli, lines);
      return;
    }

    lines.push(
      [
        { text: "maildust", cls: "tok-hi" },
        { text: " init " },
        { text: "--groups ", cls: "tok-flag" },
        { text: activeCaps.join(",") },
      ],
      [],
    );

    if (activeCaps.length === 1 && caps.has("appearance")) {
      lines.push(
        [{ text: "# Isolated: reaches zero mail", cls: "tok-dim" }],
        [{ text: "maildust", cls: "tok-hi" }, { text: " list --unread" }],
        [{ text: '→ denied: token lacks "read" group (0 messages accessible)', cls: "tok-flag" }],
        [],
        [
          { text: "maildust", cls: "tok-hi" },
          { text: " choose-theme " },
          { text: "--theme ", cls: "tok-flag" },
          { text: "grove" },
        ],
        [{ text: "→ ok: published live in 2.3 ms", cls: "tok-dim" }],
      );
    } else {
      activeCaps.forEach((cap, index) => {
        if (index > 0) {
          lines.push([]);
        }
        lines.push(...CAPABILITY_EXAMPLES[cap]);
      });
    }

    renderLines(panels.cli, lines);
  }

  function syncCapabilityButtons() {
    for (const button of capButtons) {
      const cap = button.dataset.cap;
      if (isCapabilityKey(cap)) {
        button.setAttribute("aria-pressed", String(caps.has(cap)));
      }
    }
    updateTerminal();
  }

  function activateTab(button: HTMLButtonElement, moveFocus: boolean) {
    const next = button.dataset.tab;
    if (!isViewTab(next)) {
      return;
    }
    activeTab = next;
    for (const item of tabButtons) {
      const selected = item === button;
      item.setAttribute("aria-selected", String(selected));
      item.tabIndex = selected ? 0 : -1;
    }
    panels.cli.hidden = activeTab !== "cli";
    panels.mcp.hidden = activeTab !== "mcp";
    if (moveFocus) {
      button.focus();
    }
  }

  for (const button of capButtons) {
    button.addEventListener("click", () => {
      const cap = button.dataset.cap;
      if (!isCapabilityKey(cap)) {
        return;
      }
      if (caps.has(cap)) {
        caps.delete(cap);
      } else {
        caps.add(cap);
      }
      if (activeTab !== "cli") {
        const cliTab = tabButtons.find((item) => item.dataset.tab === "cli");
        if (cliTab) activateTab(cliTab, false);
      }
      syncCapabilityButtons();
    });
  }

  for (const button of runtimeButtons) {
    button.addEventListener("click", () => {
      runtime = button.dataset.runtime === "app" ? "app" : "helper";
      for (const item of runtimeButtons) {
        item.setAttribute("aria-pressed", String(item === button));
      }
      updateTerminal();
    });
  }

  for (const button of presetButtons) {
    button.addEventListener("click", () => {
      const preset = button.dataset.agentPreset;
      caps.clear();
      if (preset === "triage") {
        caps.add("read");
        caps.add("organise");
      } else if (preset === "theme") {
        caps.add("appearance");
      }
      const cliTab = tabButtons.find((item) => item.dataset.tab === "cli");
      if (cliTab) activateTab(cliTab, false);
      syncCapabilityButtons();
    });
  }

  for (const button of tabButtons) {
    button.addEventListener("click", () => {
      activateTab(button, false);
    });
  }

  bindTablistKeys(tabList, tabButtons, (tab) => {
    activateTab(tab, true);
  });

  copyButton?.addEventListener("click", () => {
    const activePanel = activeTab === "cli" ? panels.cli : panels.mcp;
    const text = activePanel.textContent ?? "";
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

  syncCapabilityButtons();
}
