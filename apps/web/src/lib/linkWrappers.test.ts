import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { linkDestination } from "./linkWrappers";

const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}[a-z0-9]$/);
const destination = fc.tuple(label, label).map(([host, path]) => `https://${host}.example/${path}`);

describe("linkDestination", () => {
  it("unwraps a Google redirect on Google's own hosts", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "google.com",
          "www.google.com",
          "google.de",
          "google.co.uk",
          "www.google.com.au",
        ),
        destination,
        (host, target) => {
          const href = `https://${host}/url?q=${encodeURIComponent(target)}`;
          expect(linkDestination(href)).toBe(target);
        },
      ),
    );
  });

  it("leaves a /url link on any other host as written", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{4,10}$/), label, destination, (middle, tld, target) => {
        const href = `https://www.google.${middle}.${tld}/url?q=${encodeURIComponent(target)}`;
        expect(linkDestination(href)).toBe(href);
      }),
    );
  });

  it("never throws, and gives back a string, for any link", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.webUrl({ withQueryParameters: true, withFragments: true }),
          fc
            .tuple(fc.string(), fc.string())
            .map(([u, k]) => `https://urldefense.com/v3/__${u}__;${k}!!x$`),
          fc.string().map((u) => `https://urldefense.proofpoint.com/v2/url?u=${u}&d=x`),
          fc.string().map((u) => `https://nam12.safelinks.protection.outlook.com/?url=${u}`),
        ),
        (href) => {
          expect(typeof linkDestination(href)).toBe("string");
        },
      ),
    );
  });
});
