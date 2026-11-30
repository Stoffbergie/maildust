import * as Schema from "effect/Schema";

import { NonEmptyString } from "./baseSchemas.ts";

/** A courier tracking number found in a message, with the courier's tracking page. */
export const ParcelTracking = Schema.Struct({
  /** UPS, FedEx, USPS, DHL, Amazon, Royal Mail, or Post for other national posts. */
  carrier: NonEmptyString,
  number: NonEmptyString,
  url: NonEmptyString,
});
export type ParcelTracking = typeof ParcelTracking.Type;
