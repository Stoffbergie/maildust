import { MAIL_METHODS } from "@maildust/contracts";
import { useEffect, useState } from "react";

import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";

const CHECK_FOR_MILLIS = 20_000;
const CHECK_EVERY_MILLIS = 4_000;

let checkOnItsWay = false;

async function checkMail() {
  if (checkOnItsWay) return;
  checkOnItsWay = true;
  await runMail(MailClient.MailClient.use((client) => client[MAIL_METHODS.engineCheckMail]({})));
  checkOnItsWay = false;
}

/**
 * While the empty inbox is on screen and the window is in front, asks Mail to check for new mail
 * every few seconds for about twenty seconds, since someone looking at an empty inbox is usually
 * waiting for something. Coming back to the window starts again. True while it is checking.
 */
export function useCheckingForMail(): boolean {
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let repeat: ReturnType<typeof setInterval> | undefined;
    let finish: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearInterval(repeat);
      clearTimeout(finish);
      setChecking(false);
    };
    const start = () => {
      stop();
      if (!document.hasFocus()) return;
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
  }, []);
  return checking;
}
