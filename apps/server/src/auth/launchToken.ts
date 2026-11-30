// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous constant-time comparison on the upgrade path.
import * as NodeCrypto from "node:crypto";

import { TOKEN_QUERY_PARAM } from "@mailbridge/shared/connectionUrl";

/** Whether a socket upgrade URL carries this launch's token, compared in constant time. */
export function hasLaunchToken(requestUrl: URL, expectedToken: string): boolean {
  const presented = requestUrl.searchParams.get(TOKEN_QUERY_PARAM);
  if (presented === null) return false;
  const presentedBytes = Buffer.from(presented);
  const expectedBytes = Buffer.from(expectedToken);
  if (presentedBytes.length !== expectedBytes.length) return false;
  return NodeCrypto.timingSafeEqual(presentedBytes, expectedBytes);
}
