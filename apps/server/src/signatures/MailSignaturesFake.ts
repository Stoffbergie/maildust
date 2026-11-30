import { AccountId } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as FakeMailData from "../fake/FakeMailData.ts";
import * as MailSignatures from "./MailSignatures.ts";

/** One made-up signature per fake account, named after it. */
export const layer = Layer.effect(
  MailSignatures.MailSignatures,
  Effect.gen(function* () {
    const data = yield* FakeMailData.FakeMailData;
    return MailSignatures.MailSignatures.of({
      list: Effect.gen(function* () {
        const state = yield* data.read;
        const signatures = state.accounts.map((account) => ({
          id: `fake-signature-${account.id}`,
          name: account.name,
          html: `<div>Best,</div><div>${account.name}</div>`,
          text: `Best,\n${account.name}`,
        }));
        const accounts = state.accounts.map((account) => ({
          accountId: AccountId.make(account.id),
          signatureIds: [`fake-signature-${account.id}`],
          selectedId: `fake-signature-${account.id}`,
        }));
        return { signatures, accounts };
      }).pipe(Effect.withSpan("MailSignaturesFake.list")),
    });
  }),
).pipe(Layer.provide(FakeMailData.layer));
