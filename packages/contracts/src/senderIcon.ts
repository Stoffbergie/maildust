/**
 * `GET /sender-icon?address=<email>&size=<pixels>&token=<launch token>` on the local server answers
 * with an image for the sender, or `204` with no body when there is none. Images may be larger
 * than `size`; draw them scaled into the circle. SVG is served unable to run script.
 */
export const SENDER_ICON_PATH = "/sender-icon";
export const SENDER_ICON_ADDRESS_PARAM = "address";
export const SENDER_ICON_SIZE_PARAM = "size";
export const SENDER_ICON_MIN_SIZE = 16;
export const SENDER_ICON_MAX_SIZE = 512;
