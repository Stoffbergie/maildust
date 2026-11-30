// @effect-diagnostics nodeBuiltinImport:off -- Whether a host is on the public internet is a question for the system resolver and Node's address ranges.
import * as NodeDns from "node:dns/promises";
import * as NodeNet from "node:net";

const notPublic = new NodeNet.BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  notPublic.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 127],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  notPublic.addSubnet(network, prefix, "ipv6");
}

/** True for an IP address on the public internet: not this Mac, the local network or a reserved range. */
export function isPublicAddress(address: string): boolean {
  const family = NodeNet.isIP(address);
  if (family === 0) return false;
  return !notPublic.check(address, family === 6 ? "ipv6" : "ipv4");
}

async function hostIsPublic(hostname: string): Promise<boolean> {
  const literal = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  if (NodeNet.isIP(literal) !== 0) return isPublicAddress(literal);
  try {
    const found = await NodeDns.lookup(literal, { all: true });
    return found.length > 0 && found.every((entry) => isPublicAddress(entry.address));
  } catch {
    return false;
  }
}

/**
 * True when a web address points at the public internet, by what its host resolves to now. Mail
 * decides which addresses the app fetches, so one that leads back to this Mac or the local
 * network is refused, and so is one that carries a user name or password. `protocols` lists the
 * schemes that count, such as `https:`.
 */
export async function isPublicWebUrl(
  url: string,
  protocols: ReadonlyArray<string>,
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!protocols.includes(parsed.protocol)) return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  return hostIsPublic(parsed.hostname);
}
