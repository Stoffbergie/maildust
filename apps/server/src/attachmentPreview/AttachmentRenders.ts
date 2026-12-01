// @effect-diagnostics nodeBuiltinImport:off -- Cache names are hashes, and work files get random names.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ATTACHMENT_PAGE_WIDTH,
  ATTACHMENT_TEXT_LIMIT_BYTES,
  type AttachmentContent,
  type AttachmentId,
  type AttachmentPictureSize,
  type MessageRef,
} from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { sanitiseSvg, sniffImage } from "../senderIcon/iconImage.ts";
import * as MailStore from "../store/MailStore.ts";
import { attachmentKindOf, extensionOf } from "./attachmentKind.ts";
import { makeMacTools, type PictureFormat } from "./macTools.ts";
import { packagePicture } from "./packagePicture.ts";
import { pictureSizeOf } from "./pictureSize.ts";
import { decodeText, looksLikeText, readableText } from "./textLines.ts";

export type RenderedContentType =
  | "image/jpeg"
  | "image/png"
  | "image/gif"
  | "image/webp"
  | "application/pdf"
  | "text/plain; charset=utf-8";

export interface Rendered {
  readonly bytes: Uint8Array;
  readonly contentType: RenderedContentType;
}

export type PictureSize = AttachmentPictureSize | "page";

export type RenderError = "notFound" | "unavailable";

/**
 * Turns attachments into what the reader can show: small pictures for the message, and for the
 * preview a picture the browser can draw, a PDF, or plain text. Pictures made here are kept on
 * disk under a size limit, oldest let go first.
 */
export class AttachmentRenders extends Context.Service<
  AttachmentRenders,
  {
    readonly picture: (
      message: MessageRef,
      attachmentId: AttachmentId,
      size: PictureSize,
    ) => Effect.Effect<Option.Option<Rendered>, RenderError>;
    readonly file: (
      message: MessageRef,
      attachmentId: AttachmentId,
    ) => Effect.Effect<Option.Option<Rendered>, RenderError>;
  }
>()("@mailbridge/server/attachmentPreview/AttachmentRenders") {}

const MAX_CACHE_BYTES = 200 * 1024 * 1024;
const PRUNE_EVERY_WRITES = 20;
const MAX_CONCURRENT_TOOLS = 2;
const PREVIEW_PICTURE_SIDE = 4096;
const PREVIEW_DRAWING_SIDE = 2048;
const DRAWABLE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const SMALL_ENOUGH_BYTES = 600 * 1024;
const TOOL_EXTENSIONS: Readonly<Record<string, string>> = {
  doc: "doc",
  docx: "docx",
  rtf: "rtf",
  odt: "odt",
};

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

/** A work file's extension from a fixed list, so a sender's file name never reaches the disk. */
function pictureExtension(fileName: string): string {
  const extension = extensionOf(fileName);
  return PICTURE_EXTENSIONS.has(extension) ? extension : "jpg";
}

function cacheKey(parts: ReadonlyArray<string>): string {
  return NodeCrypto.createHash("sha256").update(parts.join("\n")).digest("hex");
}

function asRendered(bytes: Uint8Array): Rendered | null {
  const sniffed = sniffImage(bytes);
  if (sniffed === null || !DRAWABLE_TYPES.has(sniffed.contentType)) return null;
  return { bytes, contentType: sniffed.contentType as RenderedContentType };
}

const PNG_COLOUR_TYPE_OFFSET = 25;
const PNG_ALPHA_COLOUR_TYPES = new Set([4, 6]);

/** A PNG with an alpha channel, a GIF or a WebP may be see-through, so it stays a PNG. */
function keepsTransparency(bytes: Uint8Array): boolean {
  const sniffed = sniffImage(bytes);
  if (sniffed === null || sniffed.contentType === "image/jpeg") return false;
  if (sniffed.contentType !== "image/png") return true;
  return PNG_ALPHA_COLOUR_TYPES.has(bytes[PNG_COLOUR_TYPE_OFFSET] ?? 0);
}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const tools = yield* makeMacTools;
  const toolPermits = yield* Semaphore.make(MAX_CONCURRENT_TOOLS);
  const home = yield* Config.String("HOME");
  const cacheRoot = yield* Config.String("MAILBRIDGE_CACHE_DIRECTORY").pipe(
    Config.withDefault(`${home}/Library/Caches/Mailbridge`),
  );
  const pictureDirectory = `${cacheRoot}/attachment-pictures`;
  const workDirectory = `${cacheRoot}/attachment-work`;
  yield* fileSystem.remove(workDirectory, { recursive: true }).pipe(Effect.ignore);
  yield* fileSystem
    .makeDirectory(workDirectory, { recursive: true, mode: 0o700 })
    .pipe(Effect.ignore);
  yield* fileSystem
    .makeDirectory(pictureDirectory, { recursive: true, mode: 0o700 })
    .pipe(Effect.ignore);
  let writesSincePrune = PRUNE_EVERY_WRITES;

  const prune = Effect.gen(function* () {
    const names = yield* fileSystem
      .readDirectory(pictureDirectory)
      .pipe(Effect.orElseSucceed(() => []));
    const files: Array<{
      readonly path: string;
      readonly size: number;
      readonly modified: number;
    }> = [];
    for (const name of names) {
      const path = `${pictureDirectory}/${name}`;
      const info = yield* fileSystem.stat(path).pipe(Effect.option);
      if (Option.isNone(info)) continue;
      const modified = Option.match(info.value.mtime, {
        onNone: () => 0,
        onSome: (date) => date.getTime(),
      });
      files.push({ path, size: Number(info.value.size), modified });
    }
    let total = files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files.toSorted((left, right) => left.modified - right.modified)) {
      if (total <= MAX_CACHE_BYTES) break;
      yield* fileSystem.remove(file.path).pipe(Effect.ignore);
      total -= file.size;
    }
  });

  const readCached = (path: string) =>
    fileSystem.readFile(path).pipe(
      Effect.tap(() =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) => fileSystem.utimes(path, now / 1000, now / 1000)),
          Effect.ignore,
        ),
      ),
      Effect.option,
    );

  const writeCached = Effect.fn("AttachmentRenders.writeCached")(function* (
    path: string,
    bytes: Uint8Array,
  ) {
    yield* fileSystem.writeFile(path, bytes).pipe(Effect.ignore);
    writesSincePrune += 1;
    if (writesSincePrune >= PRUNE_EVERY_WRITES) {
      writesSincePrune = 0;
      yield* prune;
    }
  });

  /** Runs a tool on the bytes written to a private work file named only by the server. */
  const withWorkFile = Effect.fn("AttachmentRenders.withWorkFile")(function* <A>(
    bytes: Uint8Array,
    extension: string,
    use: (input: string, output: string) => Effect.Effect<A>,
  ) {
    const name = NodeCrypto.randomBytes(12).toString("hex");
    const input = `${workDirectory}/${name}.${extension}`;
    const output = `${workDirectory}/${name}-out`;
    yield* fileSystem.writeFile(input, bytes, { mode: 0o600 }).pipe(Effect.orDie);
    return yield* toolPermits
      .withPermits(1)(use(input, output))
      .pipe(
        Effect.ensuring(
          Effect.all([fileSystem.remove(input), fileSystem.remove(output)], { discard: true }).pipe(
            Effect.ignore,
          ),
        ),
      );
  });

  const convertPicture = (
    bytes: Uint8Array,
    extension: string,
    format: PictureFormat,
    size: { readonly longestSide?: number; readonly width?: number },
  ) =>
    withWorkFile(bytes, extension, (input, output) =>
      tools
        .makePicture({ input, output, format, ...size })
        .pipe(
          Effect.flatMap((made) =>
            made
              ? fileSystem.readFile(output).pipe(Effect.option)
              : Effect.succeed(Option.none<Uint8Array>()),
          ),
        ),
    ).pipe(
      Effect.map((made) =>
        Option.flatMap(made, (output) => Option.fromNullishOr(asRendered(output))),
      ),
    );

  const loadAttachment = (message: MessageRef, attachmentId: AttachmentId) =>
    store.getAttachment(message, attachmentId).pipe(
      Effect.mapError((error): RenderError => {
        switch (error._tag) {
          case "MessageNotFoundError":
          case "AttachmentNotFoundError":
            return "notFound";
          default:
            return "unavailable";
        }
      }),
    );

  const pictureOfPicture = Effect.fn("AttachmentRenders.pictureOfPicture")(function* (
    content: AttachmentContent,
    longestSide: number,
  ) {
    const size = pictureSizeOf(content.data);
    if (size._tag === "tooLarge") return Option.none<Rendered>();
    const direct = asRendered(content.data);
    const fitsAlready =
      size._tag === "known" &&
      Math.max(size.size.width, size.size.height) <= longestSide &&
      content.data.length <= SMALL_ENOUGH_BYTES;
    if (direct !== null && fitsAlready) return Option.some(direct);
    const format: PictureFormat = keepsTransparency(content.data) ? "png" : "jpeg";
    const side =
      size._tag === "known"
        ? Math.min(longestSide, Math.max(size.size.width, size.size.height))
        : longestSide;
    return yield* convertPicture(content.data, pictureExtension(content.fileName), format, {
      longestSide: side,
    });
  });

  const pictureOfSvg = (content: AttachmentContent, longestSide: number) => {
    const safe = sanitiseSvg(content.data);
    if (safe === null) return Effect.succeedNone;
    return convertPicture(safe, "svg", "png", { longestSide });
  };

  const pageOfDocument = Effect.fn("AttachmentRenders.pageOfDocument")(function* (
    content: AttachmentContent,
  ) {
    const picture = packagePicture(content.data);
    if (picture === null) return Option.none<Rendered>();
    const size = pictureSizeOf(picture);
    const direct = asRendered(picture);
    if (direct !== null && size._tag === "known" && size.size.width <= ATTACHMENT_PAGE_WIDTH) {
      return Option.some(direct);
    }
    if (size._tag === "tooLarge") return Option.none<Rendered>();
    return yield* convertPicture(picture, "jpg", "jpeg", { width: ATTACHMENT_PAGE_WIDTH });
  });

  const makePicture = (content: AttachmentContent, size: PictureSize) => {
    const kind = attachmentKindOf(content.fileName, content.mimeType);
    switch (kind._tag) {
      case "picture":
        return size === "page" ? Effect.succeedNone : pictureOfPicture(content, size);
      case "svg":
        return size === "page" ? Effect.succeedNone : pictureOfSvg(content, size);
      case "pdf":
        if (size !== "page") return Effect.succeedNone;
        return convertPicture(content.data, "pdf", "jpeg", { width: ATTACHMENT_PAGE_WIDTH });
      case "document":
        return size === "page" ? pageOfDocument(content) : Effect.succeedNone;
      case "text":
      case "other":
        return Effect.succeedNone;
    }
  };

  const cachedPicture = Effect.fn("AttachmentRenders.cachedPicture")(function* (
    message: MessageRef,
    attachmentId: AttachmentId,
    variant: string,
    make: (content: AttachmentContent) => Effect.Effect<Option.Option<Rendered>>,
  ) {
    const path = `${pictureDirectory}/${cacheKey([message.key, attachmentId, variant])}`;
    const cached = yield* readCached(path);
    if (Option.isSome(cached)) return Option.fromNullishOr(asRendered(cached.value));
    const content = yield* loadAttachment(message, attachmentId);
    const made = yield* make(content);
    if (Option.isSome(made)) yield* writeCached(path, made.value.bytes);
    return made;
  });

  const picture = (message: MessageRef, attachmentId: AttachmentId, size: PictureSize) =>
    cachedPicture(message, attachmentId, String(size), (content) => makePicture(content, size));

  const textFile = (bytes: Uint8Array) => {
    const text = readableText(decodeText(bytes.subarray(0, ATTACHMENT_TEXT_LIMIT_BYTES)));
    const rendered: Rendered = {
      bytes: new TextEncoder().encode(text),
      contentType: "text/plain; charset=utf-8",
    };
    return Option.some(rendered);
  };

  const documentText = (content: AttachmentContent) => {
    const extension = TOOL_EXTENSIONS[extensionOf(content.fileName)];
    if (extension === undefined) return Effect.succeedNone;
    return withWorkFile(content.data, extension, (input) => tools.documentText(input)).pipe(
      Effect.map((text) =>
        Option.flatMap(text, (found) =>
          found.trim() === "" ? Option.none() : textFile(new TextEncoder().encode(found)),
        ),
      ),
    );
  };

  const previewOf = (content: AttachmentContent): Effect.Effect<Option.Option<Rendered>> => {
    const kind = attachmentKindOf(content.fileName, content.mimeType);
    switch (kind._tag) {
      case "picture": {
        const size = pictureSizeOf(content.data);
        if (size._tag === "tooLarge") return Effect.succeedNone;
        const direct = asRendered(content.data);
        if (direct !== null) return Effect.succeedSome(direct);
        return convertPicture(content.data, pictureExtension(content.fileName), "jpeg", {
          longestSide: PREVIEW_PICTURE_SIDE,
        });
      }
      case "svg":
        return pictureOfSvg(content, PREVIEW_DRAWING_SIDE);
      case "pdf":
        return Effect.succeedSome<Rendered>({
          bytes: content.data,
          contentType: "application/pdf",
        });
      case "text":
        return Effect.succeed(looksLikeText(content.data) ? textFile(content.data) : Option.none());
      case "document":
        return kind.document.hasText ? documentText(content) : pageOfDocument(content);
      case "other":
        return Effect.succeedNone;
    }
  };

  const file = Effect.fn("AttachmentRenders.file")(function* (
    message: MessageRef,
    attachmentId: AttachmentId,
  ) {
    const content = yield* loadAttachment(message, attachmentId);
    return yield* previewOf(content);
  });

  return AttachmentRenders.of({ picture, file });
});

export const layer = Layer.effect(AttachmentRenders, make).pipe(Layer.provide(NodeServices.layer));
