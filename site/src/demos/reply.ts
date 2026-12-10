const REPLY_MODES = ["type", "care", "undo"] as const;
type ReplyMode = (typeof REPLY_MODES)[number];
type ReplyView = "prompt" | "composer" | "care" | "undo";

const REPLY_DRAFT_TEXT = "Works for me. I'll bring the latest mocks.";

function isReplyMode(value: string | undefined): value is ReplyMode {
  return value !== undefined && REPLY_MODES.some((mode) => mode === value);
}

export function initReplyDemo() {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-reply-mode]"));
  const stage = document.getElementById("reply-stage");
  const composer = document.getElementById("reply-composer");
  const typeTrigger = document.getElementById("reply-type-trigger");
  const draftText = document.getElementById("reply-draft-text");
  const careBanner = document.getElementById("reply-care-banner");
  const attachButton = document.getElementById("reply-attach-btn");
  const attachmentChip = document.getElementById("reply-attachment-chip");
  const undoToast = document.getElementById("reply-undo-toast");
  const undoCount = document.getElementById("reply-undo-count");
  const undoBar = document.getElementById("reply-undo-bar");
  const undoButton = document.getElementById("reply-undo-btn");
  const sendButton = document.getElementById("reply-send-btn");
  const statusEl = document.getElementById("reply-status");

  if (
    !stage ||
    !composer ||
    !typeTrigger ||
    !draftText ||
    !careBanner ||
    !attachmentChip ||
    !undoToast
  ) {
    return;
  }

  const els = {
    stage,
    composer,
    typeTrigger,
    draftText,
    careBanner,
    attachmentChip,
    undoToast,
  };

  let currentMode: ReplyMode = "type";
  let undoRaf = 0;
  let typeTimer = 0;

  function clearTimers() {
    window.cancelAnimationFrame(undoRaf);
    window.clearTimeout(typeTimer);
  }

  function announce(message: string) {
    if (statusEl) {
      statusEl.textContent = message;
    }
  }

  function showView(view: ReplyView) {
    els.typeTrigger.hidden = view !== "prompt";
    els.composer.hidden = view !== "composer" && view !== "care";
    els.careBanner.hidden = view !== "care";
    els.attachmentChip.hidden = true;
    els.undoToast.hidden = view !== "undo";
  }

  function runTypingOpen() {
    clearTimers();
    showView("composer");
    els.draftText.textContent = REPLY_DRAFT_TEXT.slice(0, 1);

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      els.draftText.textContent = REPLY_DRAFT_TEXT;
      return;
    }

    let index = 1;
    const tick = () => {
      index += 1;
      els.draftText.textContent = REPLY_DRAFT_TEXT.slice(0, index);
      if (index < REPLY_DRAFT_TEXT.length) {
        typeTimer = window.setTimeout(tick, 18);
      }
    };
    typeTimer = window.setTimeout(tick, 90);
  }

  function startUndoCountdown() {
    clearTimers();
    showView("undo");

    const totalMs = 5000;
    const start = performance.now();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (undoBar) undoBar.style.transform = "scaleX(0.6)";
      if (undoCount) undoCount.textContent = "5 s";
      return;
    }

    const step = (now: number) => {
      const elapsed = now - start;
      const remaining = Math.max(0, totalMs - elapsed);
      const ratio = remaining / totalMs;
      if (undoBar) {
        undoBar.style.transform = `scaleX(${ratio})`;
      }
      if (undoCount) {
        undoCount.textContent = `${Math.ceil(remaining / 1000)} s`;
      }
      if (remaining > 0) {
        undoRaf = window.requestAnimationFrame(step);
      } else if (undoCount) {
        undoCount.textContent = "Sent via Mail";
      }
    };
    undoRaf = window.requestAnimationFrame(step);
  }

  function setMode(mode: ReplyMode, focusStage = false) {
    clearTimers();
    currentMode = mode;
    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(button.dataset.replyMode === mode));
    }

    if (mode === "type") {
      showView("prompt");
      els.draftText.textContent = "";
    } else if (mode === "care") {
      showView("care");
      els.draftText.textContent = "Updated deck attached. Let me know what you think.";
    } else {
      startUndoCountdown();
    }

    if (focusStage) {
      els.stage.focus({ preventScroll: true });
    }
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const mode = button.dataset.replyMode;
      if (isReplyMode(mode)) {
        setMode(mode, true);
      }
    });
  }

  els.typeTrigger.addEventListener("click", () => {
    runTypingOpen();
    announce("Reply opened from keypress");
  });

  els.stage.addEventListener("keydown", (event) => {
    if (
      currentMode === "type" &&
      els.composer.hidden &&
      /^[a-z]$/i.test(event.key) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault();
      runTypingOpen();
      announce("Reply opened from keypress");
    } else if (
      currentMode === "undo" &&
      !els.undoToast.hidden &&
      (event.key === "z" || event.key === "Z")
    ) {
      event.preventDefault();
      undoButton?.click();
    }
  });

  attachButton?.addEventListener("click", () => {
    els.careBanner.hidden = true;
    els.attachmentChip.hidden = false;
    announce("Attached latest screenshot");
  });

  sendButton?.addEventListener("click", () => {
    setMode("undo", true);
    announce("Queued in 5-second outbox");
  });

  undoButton?.addEventListener("click", () => {
    clearTimers();
    showView("composer");
    els.draftText.textContent = REPLY_DRAFT_TEXT;
    announce("Send cancelled, draft reopened");
  });

  setMode("type");
}
