import { Atom } from "effect/reactivity";

import * as MailClient from "./client";

export const mailRuntime = Atom.runtime(MailClient.layer);
