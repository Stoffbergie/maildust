import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { readUiState, writeUiState } from "../lib/uiState";
import { randomId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";

const SNIPPETS_KEY = "compose.snippets";
const MAX_SNIPPETS = 50;
const MAX_SNIPPET_BODY_CHARS = 4_000;
const MAX_SNIPPETS_JSON_CHARS = 60_000;

export interface ReplySnippet {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly updatedAt: number;
}

/** First non-empty line of a snippet body for single-line previews. */
export function snippetPreview(body: string): string {
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  return firstLine ?? "";
}

function readStoredSnippets(): ReadonlyArray<ReplySnippet> {
  const stored = readUiState(SNIPPETS_KEY);
  if (!Array.isArray(stored)) return [];
  const items: Array<ReplySnippet> = [];
  for (const raw of stored) {
    if (typeof raw !== "object" || raw === null) continue;
    const candidate = raw as {
      id?: unknown;
      title?: unknown;
      body?: unknown;
      updatedAt?: unknown;
    };
    if (
      typeof candidate.id === "string" &&
      typeof candidate.title === "string" &&
      typeof candidate.body === "string"
    ) {
      items.push({
        id: candidate.id,
        title: candidate.title,
        body: candidate.body,
        updatedAt: typeof candidate.updatedAt === "number" ? candidate.updatedAt : 0,
      });
    }
  }
  return items.toSorted((left, right) => right.updatedAt - left.updatedAt).slice(0, MAX_SNIPPETS);
}

/** Saved reply snippets, newest updated first. */
export const snippetsAtom = Atom.make<ReadonlyArray<ReplySnippet>>(readStoredSnippets()).pipe(
  Atom.keepAlive,
);

export interface SnippetDialogState {
  readonly open: boolean;
  readonly editing: ReplySnippet | null;
  readonly initialBody: string;
}

export const snippetDialogAtom = Atom.make<SnippetDialogState>({
  open: false,
  editing: null,
  initialBody: "",
}).pipe(Atom.keepAlive);

function persist(next: ReadonlyArray<ReplySnippet>): boolean {
  const sorted = [...next].toSorted((left, right) => right.updatedAt - left.updatedAt);
  if (sorted.length > MAX_SNIPPETS || JSON.stringify(sorted).length > MAX_SNIPPETS_JSON_CHARS) {
    return false;
  }
  appAtomRegistry.set(snippetsAtom, sorted);
  writeUiState(SNIPPETS_KEY, sorted);
  return true;
}

/** Creates or updates a snippet and persists it to UI state. */
export function saveSnippet(input: {
  readonly id?: string;
  readonly title: string;
  readonly body: string;
}): ReplySnippet | null {
  const title = input.title.trim();
  const body = input.body.trim();
  if (title === "" || body === "") return null;
  if (body.length > MAX_SNIPPET_BODY_CHARS) {
    showToast({
      title: "Snippet is too long",
      description: `Keep snippets under ${MAX_SNIPPET_BODY_CHARS.toLocaleString()} characters.`,
      tone: "error",
    });
    return null;
  }
  const now = Date.now();
  const entry: ReplySnippet = {
    id: input.id ?? randomId(),
    title,
    body,
    updatedAt: now,
  };
  const current = appAtomRegistry.get(snippetsAtom);
  const next = [entry, ...current.filter((item) => item.id !== entry.id)];
  if (!persist(next)) {
    showToast({
      title: "Snippets are full",
      description: "Delete or shorten an existing snippet before saving another.",
      tone: "error",
    });
    return null;
  }
  return entry;
}

/** Deletes a saved snippet by id. */
export function deleteSnippet(id: string) {
  const current = appAtomRegistry.get(snippetsAtom);
  const next = current.filter((item) => item.id !== id);
  appAtomRegistry.set(snippetsAtom, next);
  writeUiState(SNIPPETS_KEY, next);
}

export function openSnippetDialog(
  options: { readonly editing?: ReplySnippet | null; readonly initialBody?: string } = {},
) {
  appAtomRegistry.set(snippetDialogAtom, {
    open: true,
    editing: options.editing ?? null,
    initialBody: options.initialBody ?? "",
  });
}

export function closeSnippetDialog() {
  appAtomRegistry.update(snippetDialogAtom, (current) => ({ ...current, open: false }));
}
