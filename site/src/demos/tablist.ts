export function bindTablistKeys(
  tabList: HTMLElement | null,
  tabs: readonly HTMLButtonElement[],
  onSelect: (tab: HTMLButtonElement) => void,
) {
  tabList?.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (index === -1) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    event.preventDefault();
    const target = tabs[nextIndex];
    if (target) {
      onSelect(target);
    }
  });
}
