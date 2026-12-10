const ARCH_FLOWS = ["read", "write", "agent"] as const;
type ArchFlow = (typeof ARCH_FLOWS)[number];

const FLOW_CAPTIONS: Record<ArchFlow, string> = {
  read: "Maildust opens ~/Library/Mail read-only (SQLite WAL + .emlx) in 0.5 ms. Apple Mail's database is never touched.",
  write:
    "Every send waits 5 s locally, then hands off to hidden Apple Mail (no Dock icon, never steals focus) so every device stays in sync.",
  agent:
    "The 2.3 ms Rust CLI & MCP server talks only to 127.0.0.1 with account- and group-scoped tokens. Zero OAuth credentials leave your Mac.",
};

function isArchFlow(value: string | undefined): value is ArchFlow {
  return value !== undefined && ARCH_FLOWS.some((flow) => flow === value);
}

export function initArchitectureDemo() {
  const diagram = document.getElementById("arch-diagram");
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-arch-flow]"));
  const caption = document.getElementById("arch-caption");

  if (!diagram || !caption) {
    return;
  }

  function setFlow(flow: ArchFlow) {
    diagram!.dataset.flow = flow;
    caption!.textContent = FLOW_CAPTIONS[flow];
    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(button.dataset.archFlow === flow));
    }
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const flow = button.dataset.archFlow;
      if (isArchFlow(flow)) {
        setFlow(flow);
      }
    });
  }

  setFlow("read");
}
