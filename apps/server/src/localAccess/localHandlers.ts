import { LocalCaller, LocalRpcGroup } from "@maildust/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as MailStore from "../store/MailStore.ts";
import { localAccessError } from "./localErrors.ts";

/** Every handler limits itself to the caller's accounts; the auth middleware already checked its group. */
export const layer = LocalRpcGroup.toLayer(
  Effect.gen(function* () {
    const store = yield* MailStore.MailStore;

    return LocalRpcGroup.of({
      overview: Effect.fn("LocalAccess.overview")(function* () {
        const caller = yield* LocalCaller;
        const allowed = new Set<string>(caller.accountIds);
        const accounts = allowed.size === 0 ? [] : yield* store.listAccounts;
        const timeZone = DateTime.zoneMakeLocal();
        const now = DateTime.setZone(yield* DateTime.now, timeZone);
        return {
          connection: { name: caller.name, groups: caller.groups },
          accounts: accounts
            .filter((account) => allowed.has(account.id))
            .map((account) => ({
              id: account.id,
              name: account.name,
              kind: account.kind,
              addresses: account.identities.map((identity) => identity.address),
            })),
          now: DateTime.formatIsoOffset(now),
          timeZone: DateTime.zoneToString(timeZone),
        };
      }, Effect.mapError(localAccessError)),
    });
  }),
);
