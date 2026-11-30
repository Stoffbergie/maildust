/**
 * `GET /message-picture?url=<https address>&token=<launch token>` on the local server answers with
 * a picture a message shows, fetched from the public internet, so the app can look at its pixels.
 * It answers `204` with no body for anything that is not a PNG, GIF, WebP or JPEG it could fetch.
 */
export const MESSAGE_PICTURE_PATH = "/message-picture";
export const MESSAGE_PICTURE_URL_PARAM = "url";
