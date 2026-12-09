import {
  ATTACHMENT_CUT_HEADER,
  ATTACHMENT_FILE_PATH,
  ATTACHMENT_FILENAME_HEADER,
  ATTACHMENT_PAGE_SIZE,
  ATTACHMENT_PICTURE_PATH,
  ATTACHMENT_PICTURE_SIZE_PARAM,
  ATTACHMENT_PICTURE_SIZES,
  ATTACHMENT_RAW_PATH,
  ATTACHMENT_ROUTE_PARAMS,
  AttachmentId,
  MailboxId,
  MessageId,
  MessageKey,
  type MessageRef,
} from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { hasLaunchToken } from "../auth/launchToken.ts";
import * as ServerConfig from "../config.ts";
import * as MailStore from "../store/MailStore.ts";
import * as AttachmentRenders from "./AttachmentRenders.ts";

const MAX_PARAM_LENGTH = 2048;

/**
 * Nothing served here can run: the type is exact and never sniffed, the policy forbids every
 * source and sandboxes the response, and opening the address downloads it instead of showing it.
 * The app's own page reads it from another origin, so it may be read cross-origin.
 */
const SAFE_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; sandbox",
  "content-disposition": "attachment",
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
};
const PICTURE_HEADERS = { ...SAFE_HEADERS, "cache-control": "private, max-age=86400" };
const FILE_HEADERS = {
  ...SAFE_HEADERS,
  "cache-control": "private, no-store",
  "access-control-expose-headers": ATTACHMENT_CUT_HEADER,
};
const RAW_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; sandbox",
  "content-disposition": "attachment",
  "cache-control": "private, no-store",
};

function boundedParam(url: URL, name: string): string | null {
  const value = url.searchParams.get(name);
  if (value === null || value === "" || value.length > MAX_PARAM_LENGTH) return null;
  return value;
}

interface AttachmentTarget {
  readonly message: MessageRef;
  readonly attachmentId: AttachmentId;
}

function targetOf(url: URL): AttachmentTarget | null {
  const id = boundedParam(url, ATTACHMENT_ROUTE_PARAMS.messageId);
  const key = boundedParam(url, ATTACHMENT_ROUTE_PARAMS.messageKey);
  const mailbox = boundedParam(url, ATTACHMENT_ROUTE_PARAMS.mailboxId);
  const attachment = boundedParam(url, ATTACHMENT_ROUTE_PARAMS.attachmentId);
  if (id === null || key === null || mailbox === null || attachment === null) return null;
  return {
    message: {
      id: MessageId.make(id),
      key: MessageKey.make(key),
      mailboxId: MailboxId.make(mailbox),
    },
    attachmentId: AttachmentId.make(attachment),
  };
}

function pictureSizeOf(url: URL): AttachmentRenders.PictureSize | null {
  const value = url.searchParams.get(ATTACHMENT_PICTURE_SIZE_PARAM);
  if (value === ATTACHMENT_PAGE_SIZE) return "page";
  return ATTACHMENT_PICTURE_SIZES.find((size) => String(size) === value) ?? null;
}

function failure(error: AttachmentRenders.RenderError) {
  return HttpServerResponse.empty({ status: error === "notFound" ? 404 : 503 });
}

const authorisedUrl = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = HttpServerRequest.toURL(request);
  if (Option.isNone(url) || !hasLaunchToken(url.value, Redacted.value(config.token))) {
    return Option.none<URL>();
  }
  return url;
});

const pictureRoute = HttpRouter.add(
  "GET",
  ATTACHMENT_PICTURE_PATH,
  Effect.gen(function* () {
    const renders = yield* AttachmentRenders.AttachmentRenders;
    const url = yield* authorisedUrl;
    if (Option.isNone(url)) return HttpServerResponse.empty({ status: 401 });
    const target = targetOf(url.value);
    const size = pictureSizeOf(url.value);
    if (target === null || size === null) return HttpServerResponse.empty({ status: 400 });
    const rendered = yield* renders
      .picture(target.message, target.attachmentId, size)
      .pipe(Effect.result);
    if (rendered._tag === "Failure") return failure(rendered.failure);
    if (Option.isNone(rendered.success)) return HttpServerResponse.empty({ status: 204 });
    return HttpServerResponse.uint8Array(rendered.success.value.bytes, {
      contentType: rendered.success.value.contentType,
      headers: PICTURE_HEADERS,
    });
  }),
);

const fileRoute = HttpRouter.add(
  "GET",
  ATTACHMENT_FILE_PATH,
  Effect.gen(function* () {
    const renders = yield* AttachmentRenders.AttachmentRenders;
    const url = yield* authorisedUrl;
    if (Option.isNone(url)) return HttpServerResponse.empty({ status: 401 });
    const target = targetOf(url.value);
    if (target === null) return HttpServerResponse.empty({ status: 400 });
    const rendered = yield* renders.file(target.message, target.attachmentId).pipe(Effect.result);
    if (rendered._tag === "Failure") return failure(rendered.failure);
    if (Option.isNone(rendered.success)) return HttpServerResponse.empty({ status: 204 });
    return HttpServerResponse.uint8Array(rendered.success.value.bytes, {
      contentType: rendered.success.value.contentType,
      headers:
        rendered.success.value.cut === true
          ? { ...FILE_HEADERS, [ATTACHMENT_CUT_HEADER]: "1" }
          : FILE_HEADERS,
    });
  }),
);

const rawRoute = HttpRouter.add(
  "GET",
  ATTACHMENT_RAW_PATH,
  Effect.gen(function* () {
    const store = yield* MailStore.MailStore;
    const url = yield* authorisedUrl;
    if (Option.isNone(url)) return HttpServerResponse.empty({ status: 401 });
    const target = targetOf(url.value);
    if (target === null) return HttpServerResponse.empty({ status: 400 });
    const content = yield* store
      .getAttachment(target.message, target.attachmentId)
      .pipe(Effect.result);
    if (content._tag === "Failure") {
      const status =
        content.failure._tag === "MessageNotFoundError" ||
        content.failure._tag === "AttachmentNotFoundError"
          ? 404
          : 503;
      return HttpServerResponse.empty({ status });
    }
    return HttpServerResponse.uint8Array(content.success.data, {
      contentType: content.success.mimeType,
      headers: {
        ...RAW_HEADERS,
        [ATTACHMENT_FILENAME_HEADER]: encodeURIComponent(content.success.fileName),
      },
    });
  }),
);

/**
 * The attachment routes, behind the launch token like the socket: a small picture of an
 * attachment for the message, the attachment in a previewable form, and raw bytes for desktop
 * streaming to disk.
 */
export const routes = Layer.mergeAll(pictureRoute, fileRoute, rawRoute);
