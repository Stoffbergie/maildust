import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class AdapterNotAvailableError extends Schema.TaggedError<AdapterNotAvailableError>()(
  "AdapterNotAvailableError",
  { adapter: Schema.String },
) {
  override get message(): string {
    return `The real ${this.adapter} adapter is not built yet. Run with the fake adapter.`;
  }
}

/** Stands in for a real adapter that does not exist yet, so selecting it fails startup clearly. */
export const layerNotAvailable = <Identifier, Shape>(
  service: Context.Service<Identifier, Shape>,
  adapter: string,
) => Layer.effect(service, Effect.fail(new AdapterNotAvailableError({ adapter })));
