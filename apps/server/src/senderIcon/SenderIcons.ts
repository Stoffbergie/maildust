import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { IconImage } from "./iconImage.ts";

/**
 * The best picture for a sender: their photo in Contacts, their Gravatar, their organisation's
 * BIMI logo, then its website icon. Nothing when none of those has one worth showing.
 */
export class SenderIcons extends Context.Service<
  SenderIcons,
  {
    readonly iconFor: (address: string) => Effect.Effect<Option.Option<IconImage>>;
  }
>()("@mailbridge/server/senderIcon/SenderIcons") {}
