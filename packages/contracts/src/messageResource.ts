/**
 * `GET /message-resource?url=<https address>&kind=style|font&token=<launch token>` on the local
 * server answers with a style sheet or a font a message links to, fetched from the public
 * internet, so the app can keep it ready and hand it to the message's frame when it is shown.
 * A style sheet comes back cleaned the way a message's own style is, with every address in it
 * made absolute. It answers `204` with no body for anything it could not fetch or that is not a
 * style sheet or a font.
 */
export const MESSAGE_RESOURCE_PATH = "/message-resource";
export const MESSAGE_RESOURCE_URL_PARAM = "url";
export const MESSAGE_RESOURCE_KIND_PARAM = "kind";
export type MessageResourceKind = "style" | "font";
