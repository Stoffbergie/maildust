import * as Schema from "effect/Schema";

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

/** A picture the app can draw, with its size as shown, after any rotation the camera recorded. */
export const PicturePreview = Schema.TaggedStruct("picture", {
  width: Schema.NullOr(PositiveInt),
  height: Schema.NullOr(PositiveInt),
});
export type PicturePreview = typeof PicturePreview.Type;

/** A PDF. Its pages are counted only in the preview, by the viewer that has it open. */
export const PdfPreview = Schema.TaggedStruct("pdf", {});
export type PdfPreview = typeof PdfPreview.Type;

/** How a text file reads best: as prose, as fixed-width source or data, or as a table. */
export const TextFormat = Schema.Literals(["prose", "code", "table"]);
export type TextFormat = typeof TextFormat.Type;

/** A text file and its first lines, each already cut to a readable length. */
export const TextPreview = Schema.TaggedStruct("text", {
  format: TextFormat,
  firstLines: Schema.Array(Schema.String),
  /** For a table, its first records read quote-aware, cell by cell. */
  firstRows: Schema.optionalKey(Schema.Array(Schema.Array(Schema.String))),
});
export type TextPreview = typeof TextPreview.Type;

/**
 * A document from a word processor, spreadsheet or slides app. `hasPicture` says the file carries
 * a picture of its first page, with its shape; `hasText` says its text can be read in the app.
 */
export const DocumentPreview = Schema.TaggedStruct("document", {
  label: Schema.String,
  picture: Schema.NullOr(Schema.Struct({ width: PositiveInt, height: PositiveInt })),
  hasText: Schema.Boolean,
});
export type DocumentPreview = typeof DocumentPreview.Type;

/** What the app can show of an attachment, decided by the server from the file itself. */
export const AttachmentPreview = Schema.Union([
  PicturePreview,
  PdfPreview,
  TextPreview,
  DocumentPreview,
]);
export type AttachmentPreview = typeof AttachmentPreview.Type;

/** The sizes a picture of an attachment is made at, by its longer side in pixels. */
export const ATTACHMENT_PICTURE_SIZES = [400, 800, 1200] as const;
export type AttachmentPictureSize = (typeof ATTACHMENT_PICTURE_SIZES)[number];

/** The width a document's first page is drawn at, in pixels. */
export const ATTACHMENT_PAGE_WIDTH = 840;

/**
 * `GET /attachment-picture?token&id&key&mailbox&attachment&size` on the local server answers with
 * a small picture of an attachment: a photo made smaller, or the first page of a PDF or document.
 * `size` is one of `ATTACHMENT_PICTURE_SIZES`, or `page` for a first page. It answers `204` when
 * there is nothing to show.
 */
export const ATTACHMENT_PICTURE_PATH = "/attachment-picture";
export const ATTACHMENT_PICTURE_SIZE_PARAM = "size";
export const ATTACHMENT_PAGE_SIZE = "page";

/**
 * `GET /attachment-file?token&id&key&mailbox&attachment` answers with an attachment in a form the
 * preview can show: a picture the browser can draw, a PDF, or plain text. It never answers with
 * anything a browser would run.
 */
export const ATTACHMENT_FILE_PATH = "/attachment-file";

/**
 * `GET /attachment-raw?token&id&key&mailbox&attachment` answers with the original attachment bytes
 * so the desktop shell can stream them straight to disk without sending base64 JSON through RPC.
 */
export const ATTACHMENT_RAW_PATH = "/attachment-raw";

/** URI-encoded original file name carried on `ATTACHMENT_RAW_PATH` responses. */
export const ATTACHMENT_FILENAME_HEADER = "x-maildust-filename";

/** The parameters naming the message and attachment on both routes. */
export const ATTACHMENT_ROUTE_PARAMS = {
  messageId: "id",
  messageKey: "key",
  mailboxId: "mailbox",
  attachmentId: "attachment",
} as const;

/** Set to `1` on a text the file route cut at `ATTACHMENT_TEXT_LIMIT_BYTES`. */
export const ATTACHMENT_CUT_HEADER = "x-maildust-cut";

/** How much of a text file the preview gets. */
export const ATTACHMENT_TEXT_LIMIT_BYTES = 2 * 1024 * 1024;
