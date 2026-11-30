import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as MailSignatures from "./MailSignatures.ts";
import { readMailSignatures, signatureLocations } from "./signatureFiles.ts";

/** Reads the files on every call: a handful of small files, and edits in Mail show at once. */
export const layer = Layer.effect(
  MailSignatures.MailSignatures,
  Effect.gen(function* () {
    const home = yield* Config.String("HOME");
    const locations = signatureLocations(home);
    return MailSignatures.MailSignatures.of({
      list: Effect.promise(() => readMailSignatures(locations)).pipe(
        Effect.withSpan("MailSignaturesReal.list"),
      ),
    });
  }),
);
