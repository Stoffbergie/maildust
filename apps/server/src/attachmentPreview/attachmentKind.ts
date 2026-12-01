import type { TextFormat } from "@mailbridge/contracts";
import { declaresTable } from "@mailbridge/shared/tableRecords";

export type AttachmentKind =
  | { readonly _tag: "picture" }
  | { readonly _tag: "svg" }
  | { readonly _tag: "pdf" }
  | { readonly _tag: "text"; readonly format: TextFormat }
  | { readonly _tag: "document"; readonly document: DocumentType }
  | { readonly _tag: "other" };

export interface DocumentType {
  readonly label: string;
  /** Whether macOS's text system can read its words. */
  readonly hasText: boolean;
  /** Whether it is a zip package that may carry a picture of its first page. */
  readonly isPackage: boolean;
}

const PICTURE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/pjpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/tiff",
  "image/bmp",
  "image/avif",
]);
const PICTURE_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "heic",
  "heif",
  "tif",
  "tiff",
  "bmp",
  "avif",
]);

const PROSE_EXTENSIONS = new Set(["txt", "text", "md", "markdown"]);
const CODE_EXTENSIONS = new Set([
  "log",
  "json",
  "xml",
  "yaml",
  "yml",
  "toml",
  "ini",
  "conf",
  "cfg",
  "env",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "zsh",
  "bash",
  "sql",
  "html",
  "htm",
  "css",
  "scss",
  "vue",
  "svelte",
  "diff",
  "patch",
]);
const CODE_TYPES = new Set([
  "application/json",
  "application/xml",
  "application/x-yaml",
  "application/yaml",
  "application/javascript",
  "application/x-javascript",
  "application/x-sh",
  "application/sql",
  "application/x-httpd-php",
]);

const DOCUMENTS_BY_EXTENSION: Readonly<Record<string, DocumentType>> = {
  doc: { label: "Word document", hasText: true, isPackage: false },
  docx: { label: "Word document", hasText: true, isPackage: true },
  rtf: { label: "Rich text document", hasText: true, isPackage: false },
  odt: { label: "OpenDocument text", hasText: true, isPackage: true },
  pages: { label: "Pages document", hasText: false, isPackage: true },
  xls: { label: "Excel spreadsheet", hasText: false, isPackage: false },
  xlsx: { label: "Excel spreadsheet", hasText: false, isPackage: true },
  numbers: { label: "Numbers spreadsheet", hasText: false, isPackage: true },
  ods: { label: "OpenDocument spreadsheet", hasText: false, isPackage: true },
  ppt: { label: "PowerPoint presentation", hasText: false, isPackage: false },
  pptx: { label: "PowerPoint presentation", hasText: false, isPackage: true },
  key: { label: "Keynote presentation", hasText: false, isPackage: true },
  odp: { label: "OpenDocument presentation", hasText: false, isPackage: true },
};

const DOCUMENT_EXTENSIONS_BY_TYPE: Readonly<Record<string, string>> = {
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.apple.pages": "pages",
  "application/x-iwork-pages-sffpages": "pages",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.apple.numbers": "numbers",
  "application/x-iwork-numbers-sffnumbers": "numbers",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.apple.keynote": "key",
  "application/x-iwork-keynote-sffkey": "key",
  "application/vnd.oasis.opendocument.presentation": "odp",
};

export function mimeEssence(mimeType: string): string {
  return (mimeType.split(";")[0] ?? "").trim().toLowerCase();
}

export function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0 || dot === fileName.length - 1) return "";
  return fileName.slice(dot + 1).toLowerCase();
}

function textFormatFor(
  fileName: string,
  mimeType: string,
  extension: string,
  essence: string,
): TextFormat | null {
  if (declaresTable(fileName, mimeType)) return "table";
  if (PROSE_EXTENSIONS.has(extension) || essence === "text/markdown") return "prose";
  if (CODE_EXTENSIONS.has(extension) || CODE_TYPES.has(essence)) return "code";
  if (essence === "text/plain" && extension === "") return "prose";
  if (essence.startsWith("text/")) return "code";
  return null;
}

/**
 * What kind of file an attachment is, from its name and declared type. Its bytes decide the rest:
 * a picture must parse as one, and text must not be binary.
 */
export function attachmentKindOf(fileName: string, mimeType: string): AttachmentKind {
  const extension = extensionOf(fileName);
  const essence = mimeEssence(mimeType);
  if (essence === "image/svg+xml" || extension === "svg") return { _tag: "svg" };
  if (PICTURE_TYPES.has(essence) || PICTURE_EXTENSIONS.has(extension)) return { _tag: "picture" };
  if (essence === "application/pdf" || extension === "pdf") return { _tag: "pdf" };
  const documentExtension = DOCUMENTS_BY_EXTENSION[extension]
    ? extension
    : DOCUMENT_EXTENSIONS_BY_TYPE[essence];
  const document =
    documentExtension === undefined ? undefined : DOCUMENTS_BY_EXTENSION[documentExtension];
  if (document !== undefined) return { _tag: "document", document };
  const format = textFormatFor(fileName, mimeType, extension, essence);
  if (format !== null) return { _tag: "text", format };
  return { _tag: "other" };
}
