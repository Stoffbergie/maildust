import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { IconImage } from "./iconImage.ts";

/**
 * How a lookup ended. Settled: a sharp picture was found or every source answered, so having
 * nothing can be remembered. Refused: a source would not talk to us (401, 403 or 451) and every
 * other source answered, so asking again soon would not help. Unanswered: a source timed out,
 * could not be reached or asked to be tried later.
 */
export type LookupOutcome = "settled" | "refused" | "unanswered";

/** The less certain of two outcomes: unanswered before refused before settled. */
export function lessCertain(left: LookupOutcome, right: LookupOutcome): LookupOutcome {
  if (left === "unanswered" || right === "unanswered") return "unanswered";
  if (left === "refused" || right === "refused") return "refused";
  return "settled";
}

/** A sender's picture, or none, and how the lookup for it ended. */
export interface IconAnswer {
  readonly image: Option.Option<IconImage>;
  readonly outcome: LookupOutcome;
}

/**
 * The best picture for a sender: their photo in Contacts, their Gravatar, their organisation's
 * BIMI logo, then its website icon. Nothing when none of those has one worth showing.
 */
export class SenderIcons extends Context.Service<
  SenderIcons,
  {
    readonly iconFor: (address: string) => Effect.Effect<IconAnswer>;
  }
>()("@mailbridge/server/senderIcon/SenderIcons") {}
