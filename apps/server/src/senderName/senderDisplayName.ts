import type { SenderDisplayName } from "@mailbridge/contracts";
import { getDomainWithoutSuffix } from "tldts";

export interface SenderNameInput {
  readonly name: string | null;
  readonly address: string;
  /** The message's subject, where GitHub names the repository as `[owner/repo]`. */
  readonly subject?: string | null;
  /** The raw `List-Id` header, when the caller has the message's headers. */
  readonly listId?: string | null;
}

const ROLE_WORDS = new Set([
  "account",
  "accounts",
  "admin",
  "alert",
  "alerts",
  "billing",
  "contact",
  "donotreply",
  "email",
  "hello",
  "info",
  "mail",
  "mailer",
  "marketing",
  "news",
  "newsletter",
  "noreply",
  "notification",
  "notifications",
  "service",
  "support",
  "team",
  "update",
  "updates",
]);

const PUBLIC_PROVIDERS = new Set([
  "aol",
  "gmail",
  "gmx",
  "googlemail",
  "hotmail",
  "icloud",
  "live",
  "mac",
  "me",
  "outlook",
  "proton",
  "protonmail",
  "yahoo",
  "yandex",
]);
const CODE_HOSTS = new Set(["github.com", "gitlab.com"]);
const ROLE_LOCAL_PART = /^(no-?reply|do-?not-?reply|notifications?|mailer|bounces?)([-_.+].*)?$/i;
const NOTIFICATION_LOCAL_PART = /^(notifications?|no-?reply|gitlab)$/i;
const GITHUB_SUBJECT_REPOSITORY = /\[([\w.-]+\/[\w.-]+)\]/;
const LIST_ID_DISPLAY = /^\s*"?([^"<]+?)"?\s*</;
const VIA_SERVICE = /^(.+?)\s+(?:\(via\s+[^)]+\)|via\s+.+)$/i;
const DOTTED_NAME = /^([a-z]{2,})[._]([a-z]{2,})$/i;

function collapse(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/^["'\s]+|["'\s]+$/g, "")
    .trim();
}

function roleWord(text: string): string {
  return text.toLowerCase().replace(/[^a-z]/g, "");
}

function isRoleName(name: string, address: string): boolean {
  if (name.toLowerCase() === address.toLowerCase()) return true;
  return ROLE_WORDS.has(roleWord(name));
}

function isRoleAddress(localPart: string): boolean {
  return ROLE_WORDS.has(roleWord(localPart)) || ROLE_LOCAL_PART.test(localPart);
}

function titleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function companyOf(host: string): string | null {
  const label = getDomainWithoutSuffix(host);
  if (label === null || label === "" || /\d/.test(label) || PUBLIC_PROVIDERS.has(label))
    return null;
  return label.split("-").map(titleCase).join(" ");
}

function projectOf(input: SenderNameInput, host: string, localPart: string): string | null {
  const listName = LIST_ID_DISPLAY.exec(input.listId ?? "")?.[1]?.trim() ?? "";
  const organisation = host.split(".").slice(-2).join(".");
  const isCodeHost = CODE_HOSTS.has(organisation) && NOTIFICATION_LOCAL_PART.test(localPart);
  if (!isCodeHost) return null;
  if (listName !== "") return listName;
  return GITHUB_SUBJECT_REPOSITORY.exec(input.subject ?? "")?.[1] ?? null;
}

/**
 * A sender's name for a list row: the repository for GitHub and GitLab notifications, the company
 * for a role account such as `noreply`, and a name read off `first.last@` when the message gave
 * none. Anything that already looks like a name is left exactly as it was.
 */
export function senderDisplayName(input: SenderNameInput): SenderDisplayName {
  const original = input.name === null ? null : input.name;
  const name = collapse(input.name ?? "");
  const address = input.address.trim();
  const at = address.lastIndexOf("@");
  const localPart = at > 0 ? address.slice(0, at) : address;
  const host = at > 0 ? address.slice(at + 1).toLowerCase() : "";
  const unchanged: SenderDisplayName = {
    name: name === "" ? address : name,
    original,
    kind: "unchanged",
    person: null,
    project: null,
  };
  if (host === "") return unchanged;

  const project = projectOf(input, host, localPart);
  if (project !== null) {
    const acting = collapse(VIA_SERVICE.exec(name)?.[1] ?? name);
    const person = isRoleName(acting, address) ? null : acting;
    const shortName = project.slice(project.lastIndexOf("/") + 1);
    return { name: shortName, original, kind: "project", person, project };
  }

  const company = companyOf(host);
  if (name === "") {
    const dotted = DOTTED_NAME.exec(localPart);
    if (dotted !== null && !isRoleAddress(localPart)) {
      const fromAddress = `${titleCase(dotted[1] ?? "")} ${titleCase(dotted[2] ?? "")}`;
      return {
        name: fromAddress,
        original,
        kind: "fromAddress",
        person: fromAddress,
        project: null,
      };
    }
    if (company === null || !isRoleAddress(localPart)) return unchanged;
    return { name: company, original, kind: "company", person: null, project: null };
  }
  if (company !== null && isRoleName(name, address)) {
    return { name: company, original, kind: "company", person: null, project: null };
  }

  return unchanged;
}

/**
 * The `fromDisplay` part of a list row: the cleaner name when there is one, else nothing, so a
 * name that already reads well is sent once.
 */
export function listSenderName(input: SenderNameInput): { readonly fromDisplay?: string } {
  const display = senderDisplayName(input);
  if (display.kind === "unchanged") return {};
  return { fromDisplay: display.name };
}
