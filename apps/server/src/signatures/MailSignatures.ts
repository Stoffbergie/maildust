import type { SignaturesResult } from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** The user's Mail signatures and which account uses which, read from Mail's files. */
export class MailSignatures extends Context.Service<
  MailSignatures,
  {
    readonly list: Effect.Effect<SignaturesResult>;
  }
>()("@mailbridge/server/signatures/MailSignatures") {}
