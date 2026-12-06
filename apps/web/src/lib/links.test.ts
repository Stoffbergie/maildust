import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { parseMailtoLink } from "./links";

const part = fc.stringMatching(/^[a-z0-9][a-z0-9.+_-]{0,10}$/);
const mailAddress = fc
  .tuple(part, fc.stringMatching(/^[a-z]{2,8}$/))
  .map(([user, host]) => `${user}@${host}.example`);

describe("parseMailtoLink", () => {
  it("keeps every address of a mail link as written, a plus included", () => {
    fc.assert(
      fc.property(fc.array(mailAddress, { minLength: 1, maxLength: 3 }), mailAddress, (to, cc) => {
        const link = parseMailtoLink(`mailto:${to.join(",")}?cc=${cc}`);
        expect(link?.to.map((address) => address.address)).toEqual(to);
        expect(link?.cc.map((address) => address.address)).toEqual([cc]);
      }),
    );
  });
});
