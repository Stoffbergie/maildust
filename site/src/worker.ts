interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface WorkerEnv {
  readonly ASSETS: AssetsBinding;
}

interface ByteRange {
  readonly start: number;
  readonly end: number;
}

type ParsedRange =
  | { readonly kind: "ok"; readonly range: ByteRange }
  | { readonly kind: "unsatisfiable" }
  | { readonly kind: "ignore" };

function parseByteRange(header: string, totalSize: number): ParsedRange {
  if (!header.startsWith("bytes=")) {
    return { kind: "ignore" };
  }
  const spec = header.slice("bytes=".length).trim();
  if (spec.length === 0 || spec.includes(",")) {
    return { kind: "ignore" };
  }
  const dash = spec.indexOf("-");
  if (dash === -1) {
    return { kind: "ignore" };
  }
  const startPart = spec.slice(0, dash).trim();
  const endPart = spec.slice(dash + 1).trim();

  if (totalSize === 0) {
    return { kind: "unsatisfiable" };
  }

  if (startPart === "") {
    if (!/^\d+$/.test(endPart)) {
      return { kind: "ignore" };
    }
    const suffix = Number(endPart);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { kind: "unsatisfiable" };
    }
    const start = Math.max(0, totalSize - suffix);
    return { kind: "ok", range: { start, end: totalSize - 1 } };
  }

  if (!/^\d+$/.test(startPart)) {
    return { kind: "ignore" };
  }
  const start = Number(startPart);
  if (!Number.isSafeInteger(start) || start >= totalSize) {
    return { kind: "unsatisfiable" };
  }

  if (endPart === "") {
    return { kind: "ok", range: { start, end: totalSize - 1 } };
  }

  if (!/^\d+$/.test(endPart)) {
    return { kind: "ignore" };
  }
  const requestedEnd = Number(endPart);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { kind: "unsatisfiable" };
  }

  return {
    kind: "ok",
    range: { start, end: Math.min(requestedEnd, totalSize - 1) },
  };
}

function sliceBodyStream(
  source: ReadableStream<Uint8Array>,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let offset = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        const chunkStart = offset;
        const chunkEnd = offset + value.byteLength - 1;
        offset += value.byteLength;

        if (chunkEnd < start) {
          continue;
        }

        const sliceStart = Math.max(0, start - chunkStart);
        const sliceEnd = Math.min(value.byteLength, end - chunkStart + 1);
        controller.enqueue(value.subarray(sliceStart, sliceEnd));

        if (chunkEnd >= end) {
          await reader.cancel().catch(() => undefined);
          controller.close();
          return;
        }
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

function applyMediaHeaders(headers: Headers): void {
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("X-Content-Type-Options", "nosniff");
}

function stripRangeHeaders(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete("range");
  headers.delete("if-range");
  return new Request(request.url, {
    method: request.method,
    headers,
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return env.ASSETS.fetch(request);
    }

    const rangeHeader = request.headers.get("range");
    const upstream = await env.ASSETS.fetch(stripRangeHeaders(request));

    if (upstream.status !== 200) {
      return upstream;
    }

    const headers = new Headers(upstream.headers);
    applyMediaHeaders(headers);

    if (!rangeHeader) {
      return new Response(request.method === "HEAD" ? null : upstream.body, {
        status: 200,
        headers,
      });
    }

    const contentLengthHeader = upstream.headers.get("content-length");
    let totalSize =
      contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader)
        ? Number(contentLengthHeader)
        : null;
    let buffered: ArrayBuffer | null = null;

    if (totalSize === null) {
      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }
      buffered = await upstream.arrayBuffer();
      totalSize = buffered.byteLength;
    }

    const parsed = parseByteRange(rangeHeader, totalSize);
    if (parsed.kind === "ignore") {
      if (buffered !== null) {
        headers.set("Content-Length", String(totalSize));
        return new Response(buffered, { status: 200, headers });
      }
      return new Response(request.method === "HEAD" ? null : upstream.body, {
        status: 200,
        headers,
      });
    }

    if (parsed.kind === "unsatisfiable") {
      if (upstream.body) {
        await upstream.body.cancel().catch(() => undefined);
      }
      headers.set("Content-Range", `bytes */${totalSize}`);
      headers.delete("Content-Length");
      return new Response(null, { status: 416, headers });
    }

    const { start, end } = parsed.range;
    const partLength = end - start + 1;
    headers.set("Content-Range", `bytes ${start}-${end}/${totalSize}`);
    headers.set("Content-Length", String(partLength));

    if (request.method === "HEAD") {
      return new Response(null, { status: 206, headers });
    }

    if (buffered !== null) {
      return new Response(buffered.slice(start, end + 1), {
        status: 206,
        headers,
      });
    }

    if (!upstream.body) {
      return new Response(null, { status: 206, headers });
    }

    return new Response(sliceBodyStream(upstream.body, start, end), {
      status: 206,
      headers,
    });
  },
};
