export const SEARCH_FIELD_ID = "mail-search";

export function focusSearchField() {
  const field = document.getElementById(SEARCH_FIELD_ID);
  if (field instanceof HTMLInputElement) {
    field.focus();
    field.select();
  }
}

export function blurActiveElement() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}
