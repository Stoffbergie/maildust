import { HttpRouter, HttpServerResponse } from "effect/http";

/** Unauthenticated readiness check. Says only that the server is up. */
export const layerHealth = HttpRouter.add(
  "GET",
  "/health",
  HttpServerResponse.jsonUnsafe({ ok: true }),
);
