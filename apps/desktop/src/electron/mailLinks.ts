import type { DesktopComposeLink, DesktopMailLinkHandler } from "@mailbridge/contracts";
import * as Electron from "electron";

import {
  COMPOSE_LINK_CHANNEL,
  GET_MAIL_LINK_HANDLER_CHANNEL,
  MAKE_DEFAULT_MAIL_LINK_HANDLER_CHANNEL,
} from "../ipc/channels.ts";
import { canChangeSystemIntegration } from "./hiddenVerification.ts";
import { deliverInbound } from "./inbound.ts";

const MAIL_SCHEME = "mailto";
const MAX_LINK_LENGTH = 64 * 1024;
const MAX_ADDRESSES = 200;

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

/** RFC 6068 percent-decoding. A `+` stays a plus: it is common in addresses. */
function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitAddresses(value: string): Array<string> {
  return value
    .split(",")
    .map((address) => address.trim())
    .filter((address) => address !== "");
}

/** Reads `mailto:a@b.c,d@e.f?cc=…&bcc=…&subject=…&body=…` into the fields of a new message. */
export function parseComposeLink(url: string): DesktopComposeLink | null {
  if (url.length > MAX_LINK_LENGTH || !url.toLowerCase().startsWith(`${MAIL_SCHEME}:`)) return null;
  const rest = url.slice(MAIL_SCHEME.length + 1);
  const queryStart = rest.indexOf("?");
  const path = queryStart === -1 ? rest : rest.slice(0, queryStart);
  const query = queryStart === -1 ? "" : rest.slice(queryStart + 1);
  const to = splitAddresses(decode(path));
  const cc: Array<string> = [];
  const bcc: Array<string> = [];
  let subject = "";
  let body = "";
  for (const field of query.split("&")) {
    const separator = field.indexOf("=");
    if (separator === -1) continue;
    const name = decode(field.slice(0, separator)).toLowerCase();
    const value = decode(field.slice(separator + 1));
    switch (name) {
      case "to":
        to.push(...splitAddresses(value));
        break;
      case "cc":
        cc.push(...splitAddresses(value));
        break;
      case "bcc":
        bcc.push(...splitAddresses(value));
        break;
      case "subject":
        subject = value;
        break;
      case "body":
        body = value.replace(/\r\n?/g, "\n");
        break;
    }
  }
  return {
    to: to.slice(0, MAX_ADDRESSES),
    cc: cc.slice(0, MAX_ADDRESSES),
    bcc: bcc.slice(0, MAX_ADDRESSES),
    subject,
    body,
  };
}

/** Opens compose for a mail link. False for anything that is not one. */
export function routeComposeLink(url: string): boolean {
  const link = parseComposeLink(url);
  if (link === null) return false;
  deliverInbound(COMPOSE_LINK_CHANNEL, link);
  return true;
}

function readMailLinkHandler(): DesktopMailLinkHandler {
  const currentAppName = Electron.app.getApplicationNameForProtocol(`${MAIL_SCHEME}:`);
  return {
    isDefault: Electron.app.isDefaultProtocolClient(MAIL_SCHEME),
    currentAppName: currentAppName === "" ? null : currentAppName,
    canChange: canChangeSystemIntegration(),
  };
}

/**
 * Lets the UI show whether Mailbridge opens mail links, and make it so when the user chooses.
 * The packaged app declares `mailto` in its Info.plist; nothing claims it at launch.
 */
export function handleMailLinkHandler(isTrustedSender: IsTrustedSender): void {
  Electron.ipcMain.handle(GET_MAIL_LINK_HANDLER_CHANNEL, (event) => {
    if (!isTrustedSender(event)) return null;
    return readMailLinkHandler();
  });
  Electron.ipcMain.handle(MAKE_DEFAULT_MAIL_LINK_HANDLER_CHANNEL, (event) => {
    if (!isTrustedSender(event)) return null;
    if (canChangeSystemIntegration()) Electron.app.setAsDefaultProtocolClient(MAIL_SCHEME);
    return readMailLinkHandler();
  });
}
