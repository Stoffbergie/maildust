import { MAIL_METHODS, type Address } from "@mailbridge/contracts";
import * as Exit from "effect/Exit";
import { useEffect, useState } from "react";

import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";

const MAX_COMPANIONS = 3;

function lower(address: string): string {
  return address.trim().toLowerCase();
}

/** The people usually on messages with these recipients and not on the draft yet. */
export function useUsualCompanions(recipients: ReadonlyArray<Address>): ReadonlyArray<Address> {
  const key = recipients.map((address) => lower(address.address)).join(",");
  const [found, setFound] = useState<{
    readonly key: string;
    readonly people: ReadonlyArray<Address>;
  }>({ key: "", people: [] });
  useEffect(() => {
    if (key === "") return;
    let current = true;
    void runMail(
      MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.peopleUsuallyIncluded]({
          recipients: key.split(",").slice(0, 50),
          limit: MAX_COMPANIONS,
        }),
      ),
    ).then((exit) => {
      if (!current || Exit.isFailure(exit)) return;
      setFound({
        key,
        people: exit.value.people.map((person) => ({ name: person.name, address: person.address })),
      });
    });
    return () => {
      current = false;
    };
  }, [key]);
  if (key === "" || found.key !== key) return [];
  const already = new Set(key.split(","));
  return found.people.filter((person) => !already.has(lower(person.address)));
}
