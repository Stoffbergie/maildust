// @effect-diagnostics nodeBuiltinImport:off -- Mail's signature files are read synchronously, a few kilobytes each.
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";

import type { AccountSignatures, MailSignature } from "@maildust/contracts";
import { AccountId } from "@maildust/contracts";
import { parseBuffer } from "bplist-parser";

import { htmlToPlainText, sanitizeMessageHtml } from "../store/messageHtml.ts";

type PlistValue = string | number | boolean | ReadonlyArray<PlistValue> | PlistDictionary;
interface PlistDictionary {
  readonly [key: string]: PlistValue;
}

const SIGNATURE_LIST = "AllSignatures.plist";
const ACCOUNT_MAP = "AccountsMap.plist";
const SIGNATURE_EXTENSION = ".mailsignature";
const UBIQUITOUS_PREFIX = "ubiquitous_";
const NO_SIGNATURE_METHODS = new Set(["None", "NoSignature"]);

export interface SignatureLocations {
  /** `~/Library/Mail/V<N>/MailData/Signatures`. */
  readonly local: string | null;
  /** iCloud's copy, used when Mail syncs signatures through iCloud Drive. */
  readonly ubiquitous: string | null;
  /** Mail's preferences, which say which signature each account uses. */
  readonly preferences: string;
}

function newestVersionFolder(root: string): string | null {
  let names: ReadonlyArray<string> = [];
  try {
    names = NodeFs.readdirSync(root);
  } catch {
    return null;
  }
  const versions = names
    .filter((name) => /^V\d+$/.test(name))
    .toSorted((left, right) => Number(right.slice(1)) - Number(left.slice(1)));
  return versions[0] === undefined ? null : NodePath.join(root, versions[0]);
}

export function signatureLocations(home: string): SignatureLocations {
  const mailVersion = newestVersionFolder(NodePath.join(home, "Library", "Mail"));
  const cloudVersion = newestVersionFolder(
    NodePath.join(home, "Library", "Mobile Documents", "com~apple~mail", "Data"),
  );
  return {
    local: mailVersion === null ? null : NodePath.join(mailVersion, "MailData", "Signatures"),
    ubiquitous: cloudVersion === null ? null : NodePath.join(cloudVersion, "Signatures"),
    preferences: NodePath.join(
      home,
      "Library",
      "Containers",
      "com.apple.mail",
      "Data",
      "Library",
      "Preferences",
      "com.apple.mail.plist",
    ),
  };
}

function decodeXmlText(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

const XML_TOKEN =
  /<(\/?)(dict|array|key|string|integer|real|true|false|date|data)(\s*\/)?>|([^<]+)/g;

/** Reads the small XML property lists Mail keeps its signature lists in. */
export function parseXmlPlist(xml: string): PlistValue | null {
  const body = xml.replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>|<\/?plist[^>]*>/g, "");
  const stack: Array<{ kind: "dict" | "array"; items: Array<PlistValue>; keys: Array<string> }> =
    [];
  let root: PlistValue | null = null;
  let open: string | null = null;
  let text = "";
  const push = (value: PlistValue) => {
    const top = stack.at(-1);
    if (top === undefined) {
      root = value;
      return;
    }
    top.items.push(value);
  };
  for (const match of body.matchAll(XML_TOKEN)) {
    const [, closing, tag, selfClosing, content] = match;
    if (content !== undefined) {
      if (open !== null) text += content;
      continue;
    }
    if (tag === "dict" || tag === "array") {
      if (closing === "/") {
        const done = stack.pop();
        if (done === undefined) return null;
        if (done.kind === "array") push(done.items);
        else {
          const dictionary: Record<string, PlistValue> = {};
          done.keys.forEach((key, index) => {
            const value = done.items[index];
            if (value !== undefined) dictionary[key] = value;
          });
          push(dictionary);
        }
      } else if (selfClosing !== undefined) {
        push(tag === "dict" ? {} : []);
      } else {
        stack.push({ kind: tag, items: [], keys: [] });
      }
      continue;
    }
    if (tag === "true" || tag === "false") {
      push(tag === "true");
      continue;
    }
    if (closing !== "/") {
      open = tag ?? null;
      text = "";
      if (selfClosing !== undefined) {
        open = null;
        if (tag === "key") stack.at(-1)?.keys.push("");
        else push("");
      }
      continue;
    }
    const value = decodeXmlText(text);
    if (tag === "key") stack.at(-1)?.keys.push(value);
    else if (tag === "integer" || tag === "real") push(Number(value));
    else push(value);
    open = null;
  }
  return root;
}

function readPlist(path: string): PlistValue | null {
  let bytes: Buffer;
  try {
    bytes = NodeFs.readFileSync(path);
  } catch {
    return null;
  }
  if (bytes.subarray(0, 6).toString("latin1") === "bplist") {
    try {
      const [root] = parseBuffer(bytes);
      return (root ?? null) as PlistValue | null;
    } catch {
      return null;
    }
  }
  return parseXmlPlist(bytes.toString("utf8"));
}

function asDictionary(value: PlistValue | null | undefined): PlistDictionary | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  return value as PlistDictionary;
}

function asStrings(value: PlistValue | undefined): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function signatureFile(locations: SignatureLocations, id: string): string | null {
  const candidates = [
    locations.local === null ? null : NodePath.join(locations.local, `${id}${SIGNATURE_EXTENSION}`),
    locations.ubiquitous === null
      ? null
      : NodePath.join(locations.ubiquitous, `${UBIQUITOUS_PREFIX}${id}${SIGNATURE_EXTENSION}`),
    locations.ubiquitous === null
      ? null
      : NodePath.join(locations.ubiquitous, `${id}${SIGNATURE_EXTENSION}`),
  ];
  return candidates.find((path) => path !== null && NodeFs.existsSync(path)) ?? null;
}

/** A signature file is a MIME message; its images are inlined so the HTML stands alone. */
async function readSignatureBody(path: string): Promise<{ html: string; text: string } | null> {
  let raw: Buffer;
  try {
    raw = NodeFs.readFileSync(path);
  } catch {
    return null;
  }
  const { simpleParser } = await import("mailparser");
  const parsed = await simpleParser(raw, { skipTextToHtml: true, skipTextLinks: true });
  const images = new Map<string, string>();
  for (const attachment of parsed.attachments) {
    const contentId = attachment.contentId?.replace(/^<|>$/g, "");
    if (contentId === undefined || !attachment.contentType.startsWith("image/")) continue;
    images.set(
      contentId,
      `data:${attachment.contentType};base64,${attachment.content.toString("base64")}`,
    );
  }
  const rawHtml = typeof parsed.html === "string" ? parsed.html : null;
  const rawText = typeof parsed.text === "string" ? parsed.text.trim() : "";
  const sanitized =
    rawHtml === null ? null : sanitizeMessageHtml(rawHtml, { inlineImages: images });
  if (sanitized === null) {
    const text = rawText !== "" || rawHtml === null ? rawText : htmlToPlainText(rawHtml);
    const escaped = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br>");
    return { html: `<div>${escaped}</div>`, text };
  }
  const html = sanitized.trim();
  const text = rawText !== "" ? rawText : htmlToPlainText(html);
  return { html, text };
}

/** Mail's chosen signature for an account, its first one when none is chosen, or none at all. */
function selectedSignature(options: {
  readonly method: PlistValue | undefined;
  readonly choice: PlistValue | undefined;
  readonly known: ReadonlySet<string>;
  readonly signatureIds: ReadonlyArray<string>;
}): string | null {
  if (typeof options.method === "string" && NO_SIGNATURE_METHODS.has(options.method)) return null;
  if (typeof options.choice === "string" && options.known.has(options.choice)) {
    return options.choice;
  }
  return options.signatureIds[0] ?? null;
}

export interface ReadSignatures {
  readonly signatures: ReadonlyArray<MailSignature>;
  readonly accounts: ReadonlyArray<AccountSignatures>;
}

/** Every signature Mail holds and which accounts use which, read without touching Mail. */
export async function readMailSignatures(locations: SignatureLocations): Promise<ReadSignatures> {
  const folder = locations.local ?? locations.ubiquitous;
  if (folder === null) return { signatures: [], accounts: [] };
  const list = readPlist(NodePath.join(folder, SIGNATURE_LIST));
  const accountMap = asDictionary(readPlist(NodePath.join(folder, ACCOUNT_MAP)));
  const preferences = asDictionary(readPlist(locations.preferences));
  const selected = asDictionary(preferences?.SignaturesSelected);
  const methods = asDictionary(preferences?.SignatureSelectionMethods);

  const signatures: Array<MailSignature> = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const dictionary = asDictionary(entry);
    const id = dictionary?.SignatureUniqueId;
    if (typeof id !== "string" || id === "") continue;
    const path = signatureFile(locations, id);
    if (path === null) continue;
    const body = await readSignatureBody(path).catch(() => null);
    if (body === null) continue;
    const name = typeof dictionary?.SignatureName === "string" ? dictionary.SignatureName : "";
    signatures.push({ id, name, html: body.html, text: body.text });
  }

  const known = new Set(signatures.map((signature) => signature.id));
  const accounts: Array<AccountSignatures> = [];
  for (const [accountId, value] of Object.entries(accountMap ?? {})) {
    const signatureIds = asStrings(asDictionary(value)?.Signatures).filter((id) => known.has(id));
    const selectedId = selectedSignature({
      method: methods?.[accountId],
      choice: selected?.[accountId],
      known,
      signatureIds,
    });
    accounts.push({ accountId: AccountId.make(accountId), signatureIds, selectedId });
  }
  return { signatures, accounts };
}
