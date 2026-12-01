/**
 * Reply prefixes: English, German (AW), Dutch and Afrikaans (Antw), Scandinavian (SV), Finnish
 * (VS), Italian (RIF), Polish (ODP), Turkish (YNT), Portuguese (RES), Greek (ΑΠ, ΣΧΕΤ), Chinese
 * (回复, 回覆, 答复) and Japanese (返信). "Ref:" is left alone: it usually means a reference.
 */
const REPLY_WORDS = [
  "re",
  "aw",
  "antw",
  "antwoord",
  "sv",
  "vs",
  "rif",
  "odp",
  "ynt",
  "res",
  "απ",
  "σχετ",
  "回复",
  "回覆",
  "答复",
  "返信",
];

/**
 * Forward prefixes: English, German (WG), Dutch (Doorst), Afrikaans (Aangestuur), French (TR),
 * Spanish (RV, Reenviado), Portuguese (ENC), Swedish (VB), Norwegian (Videresend), Polish (PD),
 * Turkish (İLT), Greek (ΠΡΘ), Chinese (转发, 轉寄) and Korean (전달).
 */
const FORWARD_WORDS = [
  "fwd",
  "fw",
  "wg",
  "doorst",
  "doorgestuurd",
  "aangestuur",
  "tr",
  "rv",
  "reenviado",
  "enc",
  "vb",
  "videresend",
  "pd",
  "i̇lt",
  "πρθ",
  "转发",
  "轉寄",
  "전달",
];

const GATEWAY_TAG = /^\[(ext|external|external email|extern|externe?|caution)\]\s*/i;
const COUNT = "(?:\\s*(?:\\[\\d+\\]|\\(\\d+\\)|\\^\\d+))?";
const PREFIX = new RegExp(
  `^(?:${[...REPLY_WORDS, ...FORWARD_WORDS].join("|")})${COUNT}\\s*[:：]\\s*`,
  "iu",
);
const LIST_TAG = /^\[[^\]]{1,40}\]\s*/;

/** One reply prefix at the start of a subject, such as "Re:", "AW:" or "Re[2]:". */
export const REPLY_PREFIX = new RegExp(`^(?:${REPLY_WORDS.join("|")})${COUNT}\\s*[:：]\\s*`, "iu");

/** One forward prefix at the start of a subject, such as "Fwd:", "FW:" or "TR:". */
export const FORWARD_PREFIX = new RegExp(
  `^(?:${FORWARD_WORDS.join("|")})${COUNT}\\s*[:：]\\s*`,
  "iu",
);
const MAX_PASSES = 20;

export type SubjectPrefixKind = "reply" | "forward";

/**
 * The subject with every reply and forward prefix removed, in any of the common languages and
 * counted forms ("Re[2]:", "AW:", "Fwd: Re: Re:"). A list tag such as "[team]" stays at the front;
 * gateway banners such as "[EXT]" go.
 */
export function baseSubject(subject: string): string {
  let rest = subject.replace(/\s+/g, " ").trim();
  let tag = "";
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const before = rest;
    rest = rest.replace(GATEWAY_TAG, "").replace(PREFIX, "").replace(GATEWAY_TAG, "");
    if (tag === "") {
      const listTag = LIST_TAG.exec(rest)?.[0] ?? "";
      if (listTag !== "" && PREFIX.test(rest.slice(listTag.length))) {
        tag = listTag.trim();
        rest = rest.slice(listTag.length);
      }
    }
    if (rest === before) break;
  }
  if (tag === "") return rest;
  return rest === "" ? tag : `${tag} ${rest}`;
}

/** The subject for a reply or forward: one prefix in front of the base subject, never a chain. */
export function prefixedSubject(subject: string, kind: SubjectPrefixKind): string {
  const base = baseSubject(subject);
  const prefix = kind === "reply" ? "Re:" : "Fwd:";
  return base === "" ? prefix : `${prefix} ${base}`;
}
