import { useAtomValue } from "@effect/atom-react";
import { MAIL_METHODS } from "@maildust/contracts";
import * as Exit from "effect/Exit";
import { useEffect, useState } from "react";

import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { engineStatusAtom } from "./mail";

const CHECK_FOR_MILLIS = 20_000;
const CHECK_EVERY_MILLIS = 4_000;

let checkOnItsWay = false;

/** Whether Mail can be asked without starting it or making macOS ask for permission. */
function useMailCanCheck(): boolean {
  const status = useAtomValue(engineStatusAtom);
  if (status._tag !== "Success") return false;
  const engine = status.value;
  return engine.mode === "live" && engine.mail.running && engine.automation === "allowed";
}

/**
 * While the empty inbox is on screen and the window is in front, asks Mail to check for new mail
 * every few seconds for about twenty seconds, since someone looking at an empty inbox is usually
 * waiting for something. Coming back to the window starts again; a check Mail refuses stops it.
 * True while it is checking.
 */
export function useCheckingForMail(): boolean {
  const canCheck = useMailCanCheck();
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let repeat: ReturnType<typeof setInterval> | undefined;
    let finish: ReturnType<typeof setTimeout> | undefined;
    let burst = 0;
    const stop = () => {
      burst += 1;
      clearInterval(repeat);
      clearTimeout(finish);
      setChecking(false);
    };
    const checkMail = async () => {
      if (checkOnItsWay) return;
      checkOnItsWay = true;
      const askedIn = burst;
      const exit = await runMail(
        MailClient.MailClient.use((client) => client[MAIL_METHODS.engineCheckMail]({})),
      );
      checkOnItsWay = false;
      if (Exit.isFailure(exit) && askedIn === burst) stop();
    };
    const start = () => {
      stop();
      if (!canCheck || !document.hasFocus()) return;
      setChecking(true);
      void checkMail();
      repeat = setInterval(() => void checkMail(), CHECK_EVERY_MILLIS);
      finish = setTimeout(stop, CHECK_FOR_MILLIS);
    };
    start();
    window.addEventListener("focus", start);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", stop);
      stop();
    };
  }, [canCheck]);
  return checking;
}
