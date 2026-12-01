import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { IconImage } from "./iconImage.ts";

/**
 * A sender's picture, or none, and whether that answer can be remembered. It is settled when a
 * sharp picture was found or every source answered; when a source timed out, could not be
 * reached or asked to be tried later, it is not, so the sender is asked about again soon instead
 * of being remembered as having nothing.
 */
export interface IconAnswer {
  readonly image: Option.Option<IconImage>;
  readonly settled: boolean;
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
