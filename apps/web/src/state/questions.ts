import type {
  ConversationSummary,
  MessageDetail,
  MessageRef,
  MessageSummary,
} from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import type { ScopeKey } from "./scopes";

/** The one sender a delete can block, and how often the owner has written to them. */
export interface BlockableSender {
  readonly address: string;
  readonly name: string;
  readonly timesEmailed: number;
  /** A message they sent, to find the rest of their inbox mail by. */
  readonly message: MessageSummary | null;
}

export interface DeleteQuestion {
  readonly _tag: "delete";
  readonly rows: ReadonlyArray<ConversationSummary>;
  readonly scopeKey: ScopeKey;
  /** Null when the selection has more than one sender, or the sender is the owner. */
  readonly blockable: BlockableSender | null;
}

export interface UnsubscribeQuestion {
  readonly _tag: "unsubscribe";
  readonly detail: MessageDetail;
  readonly row: ConversationSummary;
  readonly scopeKey: ScopeKey;
  readonly senderName: string;
  /** The sender's other inbox messages, outside this conversation. */
  readonly others: ReadonlyArray<MessageRef>;
}

/** A question with two real answers, asked once, over the app. */
export type Question = DeleteQuestion | UnsubscribeQuestion;

export const questionAtom = Atom.make<Question | null>(null).pipe(Atom.keepAlive);

export function ask(question: Question) {
  appAtomRegistry.set(questionAtom, question);
}

export function closeQuestion() {
  appAtomRegistry.set(questionAtom, null);
}

export function isQuestionOpen(): boolean {
  return appAtomRegistry.get(questionAtom) !== null;
}
