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
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Semaphore from "effect/Semaphore";

import { prepareSvg, sniffImage } from "../senderIcon/iconImage.ts";
import * as MailStore from "../store/MailStore.ts";
import { attachmentKindOf, extensionOf } from "./attachmentKind.ts";
import { stopAllTools } from "./confinedTool.ts";
import { makeMacTools, type PictureFormat } from "./macTools.ts";
import { packagePicture } from "./packagePicture.ts";
import { pictureSizeOf } from "./pictureSize.ts";
import { MAX_DRAWING_BYTES } from "./previewFacts.ts";
import { bytesAccess, readToolOutput } from "./randomAccess.ts";
import { makeRenderCache } from "./renderCache.ts";
import { decodeText, looksLikeText, readableText } from "./textLines.ts";

export type RenderedContentType =
  | "image/jpeg"
  | "image/png"
  | "image/gif"
  | "image/webp"
  | "image/svg+xml"
  | "application/pdf"
  | "text/plain; charset=utf-8";

export interface Rendered {
  readonly bytes: Uint8Array;
  readonly contentType: RenderedContentType;
  /** True when a text was cut at the preview's limit. */
  readonly cut?: boolean;
}

export type PictureSize = AttachmentPictureSize | "page";

export type RenderError = "notFound" | "unavailable";

/**
 * Turns attachments into what the reader can show: small pictures for the message, and for the
 * preview a picture the browser can draw, a PDF, or plain text. The attachment is always looked
 * up first; pictures made from it are kept on disk named by a hash of its bytes, under a limit.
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
const MAX_CONCURRENT_TOOLS = 2;
/** Renders allowed to hold an attachment's bytes at once; later ones wait holding nothing. */
const MAX_PENDING_RENDERS = 4;
const MAX_PICTURE_TOOL_INPUT_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_TOOL_INPUT_BYTES = 20 * 1024 * 1024;
const MAX_TOOL_OUTPUT_BYTES = 24 * 1024 * 1024;
const OUTPUT_NAME = "output";
const PREVIEW_PICTURE_SIDE = 4096;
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

/** Names a picture by what it was made from: the attachment's bytes, its kind and the variant. */
function cacheName(content: AttachmentContent, variant: string): string {
  const kind = attachmentKindOf(content.fileName, content.mimeType)._tag;
  return NodeCrypto.createHash("sha256")
    .update(`${kind}\n${variant}\n`)
    .update(content.data)
    .digest("hex");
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

/**
 * An SVG prepared by the same single pass as sender icons, for an image element only. One that
 * refers outside itself, brings in a picture, or is larger than the cap is refused.
 */
function drawing(content: AttachmentContent): Option.Option<Rendered> {
  const prepared = prepareSvg(content.data, MAX_DRAWING_BYTES);
  if (prepared === null) return Option.none();
  return Option.some({ bytes: prepared.bytes, contentType: "image/svg+xml" });
}

function textFile(text: string, cut: boolean): Option.Option<Rendered> {
  const bytes = new TextEncoder().encode(readableText(text));
  return Option.some({ bytes, contentType: "text/plain; charset=utf-8", cut });
}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const serviceScope = yield* Effect.scope;
  const fileSystem = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const toolPermits = yield* Semaphore.make(MAX_CONCURRENT_TOOLS);
  const renderPermits = yield* Semaphore.make(MAX_PENDING_RENDERS);
  const inFlight = new Map<string, Deferred.Deferred<Option.Option<Rendered>, RenderError>>();

  /**
   * Does the work for a key once at a time: a request for a key already being worked on waits for
   * that work and shares its answer instead of starting its own. The work runs in the service's
   * own scope, not the asker's, so an asker that goes away only stops waiting; the work finishes,
   * answers everyone still waiting, and always clears its entry.
   */
  const shared = Effect.fn("AttachmentRenders.shared")(function* (
    key: string,
    work: Effect.Effect<Option.Option<Rendered>, RenderError>,
  ) {
    const running = inFlight.get(key);
    if (running !== undefined) return yield* Deferred.await(running);
    const deferred = yield* Deferred.make<Option.Option<Rendered>, RenderError>();
    inFlight.set(key, deferred);
    yield* work.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => inFlight.delete(key)).pipe(Effect.andThen(Deferred.done(deferred, exit))),
      ),
      Effect.forkIn(serviceScope),
    );
    return yield* Deferred.await(deferred);
  });
  const home = yield* Config.String("HOME");
  const cacheRoot = yield* Config.String("MAILBRIDGE_CACHE_DIRECTORY").pipe(
    Config.withDefault(`${home}/Library/Caches/Mailbridge`),
  );
  const cache = yield* makeRenderCache(`${cacheRoot}/attachment-pictures`, MAX_CACHE_BYTES);
  const workRoot = `${cacheRoot}/attachment-work`;
  yield* fileSystem.remove(workRoot, { recursive: true }).pipe(Effect.ignore);
  yield* fileSystem.makeDirectory(workRoot, { recursive: true, mode: 0o700 }).pipe(Effect.ignore);
  const workDirectory = yield* fileSystem
    .realPath(workRoot)
    .pipe(Effect.orElseSucceed(() => workRoot));
  const userTemporaryDirectory = yield* spawner
    .string(ChildProcess.make("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"]))
    .pipe(
      Effect.flatMap((output) => fileSystem.realPath(output.trim().replace(/\/$/, ""))),
      Effect.orElseSucceed(() => "/nonexistent-user-temporary-directory"),
    );
  const tools = makeMacTools(workDirectory, userTemporaryDirectory);
  yield* Effect.addFinalizer(() => Effect.sync(stopAllTools));

  /**
   * Gives a tool its own private folder holding only the bytes it works on, named by the server,
   * and removes the folder and everything in it afterwards.
   */
  const withJob = Effect.fn("AttachmentRenders.withJob")(function* <A>(
    bytes: Uint8Array,
    extension: string,
    use: (job: string, input: string, output: string) => Effect.Effect<A>,
  ) {
    const job = `${workDirectory}/${NodeCrypto.randomBytes(12).toString("hex")}`;
    yield* fileSystem.makeDirectory(job, { mode: 0o700 }).pipe(Effect.orDie);
    const input = `${job}/input.${extension}`;
    const output = `${job}/${OUTPUT_NAME}`;
    return yield* fileSystem
      .writeFile(input, bytes, { mode: 0o600 })
      .pipe(
        Effect.orDie,
        Effect.andThen(toolPermits.withPermits(1)(use(job, input, output))),
        Effect.ensuring(fileSystem.remove(job, { recursive: true }).pipe(Effect.ignore)),
      );
  });

  const convertPicture = (
    bytes: Uint8Array,
    extension: string,
    format: PictureFormat,
    size: { readonly longestSide?: number; readonly width?: number },
  ) => {
    if (bytes.length > MAX_PICTURE_TOOL_INPUT_BYTES) return Effect.succeedNone;
    return withJob(bytes, extension, (job, input, output) =>
      tools
        .makePicture({ jobDirectory: job, input, output, format, ...size })
        .pipe(
          Effect.flatMap((made) =>
            made
              ? Effect.sync(() =>
                  Option.fromNullishOr(readToolOutput(job, OUTPUT_NAME, MAX_TOOL_OUTPUT_BYTES)),
                )
              : Effect.succeed(Option.none<Uint8Array>()),
          ),
        ),
    ).pipe(
      Effect.map((made) =>
        Option.flatMap(made, (output) => Option.fromNullishOr(asRendered(output))),
      ),
    );
  };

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

  const pageOfDocument = Effect.fn("AttachmentRenders.pageOfDocument")(function* (
    content: AttachmentContent,
  ) {
    const picture = packagePicture(bytesAccess(content.data));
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
      case "pdf":
        if (size !== "page") return Effect.succeedNone;
        return convertPicture(content.data, "pdf", "jpeg", { width: ATTACHMENT_PAGE_WIDTH });
      case "document":
        return size === "page" ? pageOfDocument(content) : Effect.succeedNone;
      case "svg":
      case "text":
      case "other":
        return Effect.succeedNone;
    }
  };

  const renderPicture = Effect.fn("AttachmentRenders.renderPicture")(function* (
    message: MessageRef,
    attachmentId: AttachmentId,
    size: PictureSize,
  ) {
    const content = yield* loadAttachment(message, attachmentId);
    if (attachmentKindOf(content.fileName, content.mimeType)._tag === "svg") {
      return size === "page" ? Option.none<Rendered>() : drawing(content);
    }
    const name = cacheName(content, String(size));
    const cached = yield* cache.read(name);
    if (Option.isSome(cached)) return Option.fromNullishOr(asRendered(cached.value));
    const made = yield* makePicture(content, size);
    if (Option.isSome(made)) yield* cache.admit(name, made.value.bytes);
    return made;
  });

  const picture = (message: MessageRef, attachmentId: AttachmentId, size: PictureSize) =>
    shared(
      JSON.stringify(["picture", message.id, message.key, message.mailboxId, attachmentId, size]),
      renderPermits.withPermits(1)(renderPicture(message, attachmentId, size)),
    );

  const documentText = (content: AttachmentContent) => {
    const extension = TOOL_EXTENSIONS[extensionOf(content.fileName)];
    if (extension === undefined || content.data.length > MAX_TEXT_TOOL_INPUT_BYTES) {
      return Effect.succeedNone;
    }
    return withJob(content.data, extension, (job, input) =>
      tools.documentText(job, input, ATTACHMENT_TEXT_LIMIT_BYTES),
    ).pipe(
      Effect.map((found) =>
        Option.flatMap(found, (document) =>
          document.text.trim() === "" ? Option.none() : textFile(document.text, document.cut),
        ),
      ),
    );
  };

  const plainText = (content: AttachmentContent) => {
    if (!looksLikeText(content.data)) return Option.none<Rendered>();
    const cut = content.data.length > ATTACHMENT_TEXT_LIMIT_BYTES;
    return textFile(decodeText(content.data.subarray(0, ATTACHMENT_TEXT_LIMIT_BYTES)), cut);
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
        return Effect.succeed(drawing(content));
      case "pdf":
        return Effect.succeedSome<Rendered>({
          bytes: content.data,
          contentType: "application/pdf",
        });
      case "text":
        return Effect.succeed(plainText(content));
      case "document":
        return kind.document.hasText ? documentText(content) : pageOfDocument(content);
      case "other":
        return Effect.succeedNone;
    }
  };

  const file = (message: MessageRef, attachmentId: AttachmentId) =>
    shared(
      JSON.stringify(["file", message.id, message.key, message.mailboxId, attachmentId]),
      renderPermits.withPermits(1)(
        loadAttachment(message, attachmentId).pipe(Effect.flatMap(previewOf)),
      ),
    );

  return AttachmentRenders.of({ picture, file });
});

export const layer = Layer.effect(AttachmentRenders, make).pipe(Layer.provide(NodeServices.layer));
