import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { formatAddress, formatAddressList, parseAddressList, shortName } from "./addresses";

const letters = fc
  .string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzéøß"), minLength: 1, maxLength: 8 })
  .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`);
const SUFFIXES = new Set([
  "jr",
  "sr",
  "ii",
  "iii",
  "iv",
  "phd",
  "md",
  "esq",
  "inc",
  "llc",
  "llp",
  "ltd",
  "plc",
  "corp",
  "co",
  "gmbh",
  "ag",
  "kg",
  "sa",
  "sas",
  "sarl",
  "srl",
  "spa",
  "bv",
  "nv",
  "ab",
  "oy",
  "pty",
]);
const givenName = letters.filter((word) => !SUFFIXES.has(word.toLowerCase()));
const mailAddress = fc
  .tuple(letters, letters)
  .map(([user, host]) => `${user.toLowerCase()}@${host.toLowerCase()}.com`);
const personName = fc.oneof(
  letters,
  fc.tuple(letters, letters).map(([first, last]) => `${first} ${last}`),
  fc.tuple(letters, letters).map(([first, last]) => `${last}, ${first}`),
  fc.tuple(letters, letters).map(([first, last]) => `${last}; ${first}`),
  letters.map((company) => `${company}, Inc.`),
);

const namedAddress = fc.record({ name: personName, address: mailAddress });

describe("addresses", () => {
  it("reads back every address it writes, names with commas included", () => {
    fc.assert(
      fc.property(fc.array(namedAddress, { minLength: 1, maxLength: 4 }), (addresses) => {
        expect(parseAddressList(formatAddressList(addresses))).toEqual(addresses);
      }),
    );
  });

  it("finds the first name of a name written Last, First, with combining marks too", () => {
    fc.assert(
      fc.property(givenName, letters, mailAddress, (first, last, address) => {
        const decomposed = first.normalize("NFD");
        expect(shortName({ name: `${last}, ${decomposed}`, address })).toBe(decomposed);
      }),
    );
  });

  it("forwards a sender with no address by the name as written", () => {
    fc.assert(
      fc.property(
        personName,
        fc.constantFrom("", String.fromCodePoint(0x202e), "=?utf-8?q?x?="),
        (name, extra) => {
          const written = `${name}${extra}`;
          expect(formatAddress({ name: written, address: "" })).toBe(written);
        },
      ),
    );
  });
});
