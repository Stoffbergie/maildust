/** What one look at an unsubscribe page found, and what it did about it. */
export type PageStepReport =
  | { readonly kind: "done" }
  | { readonly kind: "loginRequired" }
  | { readonly kind: "captcha" }
  | { readonly kind: "acted"; readonly filledAddress: boolean; readonly pressed: string }
  | { readonly kind: "nothingToDo" };

/**
 * Runs inside the page, in an isolated world, and must stay self-contained: it is sent as source.
 * It reads the page, reports success, a login wall or a human check, and otherwise fills the one
 * address field with `address` and presses the control that completes the unsubscribe. It never
 * types anything but `address`, never touches a field that already holds a value, and never
 * presses a control named in `pressedOnThisPage` again.
 */
export function unsubscribePageStep(
  address: string,
  hasActed: boolean,
  pressedOnThisPage: ReadonlyArray<string>,
): PageStepReport {
  const STRONG_SUCCESS = [
    /\byou('| ha)ve been (successfully )?(unsubscribed|removed|opted out)/,
    /\byou are (now )?(unsubscribed|opted out)/,
    /\byou're (now )?(unsubscribed|opted out)/,
    /\b(successfully|been) unsubscribed\b/,
    /\bunsubscribed successfully\b/,
    /\bunsubscribe (was |is )?(successful|complete|confirmed)/,
    /\bunsubscription (is )?(successful|complete|confirmed)/,
    /\bhas been (unsubscribed|removed from)/,
    /\byou (will|won't|will not) (no longer|not) receive\b/,
    /\byou will no longer (receive|get|be sent)\b/,
    /\bno longer (be )?(subscribed|receiving)\b/,
    /\b(successfully )?opted out\b.*\b(success|confirmed|complete)/,
    /\bwe('| ha)ve removed\b/,
    /\b(u|je|jy) (bent|is) (suksesvol )?(afgemeld|uitgeschreven)/,
    /\b(erfolgreich )?abgemeldet\b/,
    /\b(vous (êtes|etes|avez été|avez ete) )(désabonné|desabonne|désinscrit|desinscrit)/,
    /\bdésinscription (confirmée|réussie)/,
    /\b(te has|has sido|ha sido) dad[oa] de baja\b/,
    /\bbaja confirmada\b/,
  ];
  const WEAK_SUCCESS = [
    /\b(preferences|settings|changes|subscriptions?) (have been |has been |were |was )?(updated|saved)\b/,
    /\bsorry to see you go\b/,
    /\bthank you\b.*\bunsubscri/,
    /\brequest (has been )?(received|processed)\b/,
  ];
  const STRONG_BUTTON =
    /\b(unsubscribe|opt[\s-]?out|remove me|afmeld|uitschrijven|abmelden|abbestellen|d[ée]sabonner|d[ée]sinscri|darse de baja|dar de baja|cancel(ar)? (my )?subscription)/;
  const CONFIRM_BUTTON =
    /^(yes[,!.]?\s*)?(confirm|i'?m sure|yes|bevestig|best[äa]tigen|confirmer|confirmar)\b/;
  const GENERIC_BUTTON =
    /^(submit|save|update|continue|send|ok|done|apply|stuur|indienen|senden|envoyer|enviar)\b/;
  const NEVER_PRESS =
    /resubscribe|re-subscribe|subscribe again|keep|stay|don'?t|do not|not now|no,? thanks|never ?mind|go back|^back|^cancel$|manage|sign ?in|log ?in|register|sign ?up|join|^subscribe|create account|forgot|privacy|contact|help|home/;
  const UNSUBSCRIBE_ALL_OPTION =
    /unsubscribe (me )?from (all|everything)|opt[\s-]?out (of|from) (all|everything)|all (marketing |promotional |newsletter )?(emails|e-mails|communications|mailings|messages)|alle (e-?mails|nieuwsbrieven|berichten)|van alles afmelden|von allen abmelden/;
  const UNSUBSCRIBE_CHOICE = /^\s*(unsubscribe|opt[\s-]?out|afmelden|abmelden|d[ée]sabonner)\b/;
  const CAPTCHA_SELECTOR =
    'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]';

  function renderedText(element: Element): string {
    const html = element as HTMLElement;
    if (typeof html.innerText === "string") return html.innerText;
    const parts: Array<string> = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent !== null && parent.closest("script, style, noscript, template") !== null) continue;
      parts.push(node.nodeValue ?? "");
    }
    return parts.join(" ");
  }

  function textOf(element: Element | null): string {
    if (element === null) return "";
    return renderedText(element).replace(/\s+/g, " ").trim().toLowerCase();
  }

  function isVisible(element: Element): boolean {
    const html = element as HTMLElement;
    if (html.hidden) return false;
    if (element instanceof HTMLInputElement && element.type === "hidden") return false;
    if (typeof html.checkVisibility === "function") {
      return html.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    }
    for (let current: Element | null = element; current !== null; current = current.parentElement) {
      const style = window.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden") return false;
      if ((current as HTMLElement).hidden) return false;
    }
    return true;
  }

  function isEnabled(element: Element): boolean {
    return (
      !(element as HTMLInputElement).disabled && element.getAttribute("aria-disabled") !== "true"
    );
  }

  function labelOf(control: Element): string {
    const parts: Array<string> = [];
    const id = control.getAttribute("id");
    if (id !== null && id !== "") {
      for (const label of Array.from(document.querySelectorAll("label"))) {
        if (label.htmlFor === id) parts.push(textOf(label));
      }
    }
    const wrapping = control.closest("label");
    if (wrapping !== null) parts.push(textOf(wrapping));
    parts.push((control.getAttribute("aria-label") ?? "").toLowerCase());
    return parts.join(" ").trim();
  }

  function controlText(control: Element): string {
    if (control instanceof HTMLInputElement)
      return (control.value || control.getAttribute("aria-label") || "").toLowerCase().trim();
    return (
      textOf(control) ||
      control.getAttribute("aria-label") ||
      control.getAttribute("title") ||
      ""
    )
      .toLowerCase()
      .trim();
  }

  function pageText(): string {
    return textOf(document.body).slice(0, 30000);
  }

  function matchesAny(patterns: ReadonlyArray<RegExp>, text: string): boolean {
    return patterns.some((pattern) => pattern.test(text));
  }

  function isEmailField(input: HTMLInputElement): boolean {
    const type = input.type.toLowerCase();
    if (type === "email") return true;
    if (type !== "text" && type !== "") return false;
    const hints = [
      input.name,
      input.id,
      input.placeholder,
      input.autocomplete,
      input.getAttribute("aria-label") ?? "",
      labelOf(input),
    ]
      .join(" ")
      .toLowerCase();
    return /e-?mail|epos|e-?post|correo|courriel/.test(hints);
  }

  const UNSUBSCRIBE_WORDS = /unsubscri|opt[\s-]?out|afmeld|abmeld|d[ée]sabonn|baja/;
  const NEARBY_TEXT_LIMIT = 800;
  const headline = [document.title, ...Array.from(document.querySelectorAll("h1, h2")).map(textOf)]
    .join(" ")
    .toLowerCase();
  const pageIsAboutUnsubscribing = UNSUBSCRIBE_WORDS.test(headline);

  /**
   * Whether a control belongs to unsubscribing: the page's title or heading says so, or the
   * words sit in its own form, or in the small block around a control outside any form. The page
   * as a whole never counts, so a mention elsewhere, such as a footer link, does not make an
   * unrelated button the one to press.
   */
  function isAboutUnsubscribing(control: Element): boolean {
    if (pageIsAboutUnsubscribing) return true;
    const form = control.closest("form");
    if (form !== null) return UNSUBSCRIBE_WORDS.test(textOf(form));
    for (
      let block: Element | null = control;
      block !== null && block !== document.body && block !== document.documentElement;
      block = block.parentElement
    ) {
      const text = textOf(block);
      if (text.length > NEARBY_TEXT_LIMIT) return false;
      if (UNSUBSCRIBE_WORDS.test(text)) return true;
    }
    return false;
  }

  function buttonScore(control: Element): number {
    const text = controlText(control);
    if (text === "" || text.length > 60) return 0;
    if (NEVER_PRESS.test(text)) return 0;
    if (STRONG_BUTTON.test(text)) return 10;
    if (!isAboutUnsubscribing(control)) return 0;
    if (CONFIRM_BUTTON.test(text)) return 8;
    if (GENERIC_BUTTON.test(text)) return 5;
    return 0;
  }

  const text = pageText();
  if (matchesAny(STRONG_SUCCESS, text) || (hasActed && matchesAny(WEAK_SUCCESS, text))) {
    return { kind: "done" };
  }
  const passwords = Array.from(document.querySelectorAll('input[type="password"]')).filter(
    isVisible,
  );
  if (passwords.length > 0) return { kind: "loginRequired" };
  if (Array.from(document.querySelectorAll(CAPTCHA_SELECTOR)).some(isVisible))
    return { kind: "captcha" };

  const controls = Array.from(
    document.querySelectorAll(
      'button, input[type="submit"], input[type="button"], [role="button"], a[href]',
    ),
  ).filter((control) => isVisible(control) && isEnabled(control));
  const SIGN_UP_BUTTON =
    /^(subscribe|sign ?up|join|register|get updates|stay (informed|in touch))\b/;
  function isSignUpForm(form: HTMLFormElement | null): boolean {
    if (form === null) return false;
    return Array.from(form.querySelectorAll('button, input[type="submit"]')).some((control) =>
      SIGN_UP_BUTTON.test(controlText(control)),
    );
  }
  const emailFields = Array.from(document.querySelectorAll("input")).filter(
    (input) =>
      isVisible(input) &&
      isEnabled(input) &&
      !input.readOnly &&
      isEmailField(input) &&
      !isSignUpForm(input.form),
  );

  let best: { control: Element; score: number; form: HTMLFormElement | null } | null = null;
  for (const control of controls) {
    const form = control.closest("form");
    const formHasAddress = form !== null && emailFields.some((field) => field.form === form);
    if (control.tagName === "A" && !STRONG_BUTTON.test(controlText(control))) continue;
    if (pressedOnThisPage.includes(controlText(control).slice(0, 40))) continue;
    let score = buttonScore(control);
    if (score === 0) continue;
    if (formHasAddress) score += 3;
    if (best === null || score > best.score) best = { control, score, form };
  }

  const fieldsToFill = emailFields.filter((field) => {
    if (field.value.trim() !== "") return false;
    if (best !== null && best.form !== null) return field.form === best.form;
    return field.form === null || best === null;
  });
  let filledAddress = false;
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  for (const field of fieldsToFill.slice(0, 1)) {
    field.focus();
    if (valueSetter !== undefined) valueSetter.call(field, address);
    else field.value = address;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    filledAddress = true;
  }

  let choseUnsubscribeAll = false;
  for (const option of Array.from(
    document.querySelectorAll('input[type="checkbox"], input[type="radio"]'),
  )) {
    const input = option as HTMLInputElement;
    if (!isEnabled(input) || input.checked) continue;
    const label = labelOf(input);
    const wantsAll = UNSUBSCRIBE_ALL_OPTION.test(label);
    const wantsChoice = input.type === "radio" && UNSUBSCRIBE_CHOICE.test(label);
    if (!wantsAll && !wantsChoice) continue;
    input.click();
    choseUnsubscribeAll = true;
  }

  if (best !== null && best.score >= 5) {
    (best.control as HTMLElement).click();
    return { kind: "acted", filledAddress, pressed: controlText(best.control).slice(0, 40) };
  }
  const filledForm = fieldsToFill[0]?.form ?? null;
  if (filledAddress && filledForm !== null && isAboutUnsubscribing(filledForm)) {
    filledForm.requestSubmit();
    return { kind: "acted", filledAddress, pressed: "form" };
  }
  if (choseUnsubscribeAll) return { kind: "acted", filledAddress, pressed: "option" };
  return { kind: "nothingToDo" };
}
