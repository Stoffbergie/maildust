import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

function failureMessage(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

/** The loading or failure line a pane shows while it has no value to render. */
export function ResultNotice({
  result,
}: {
  readonly result: AsyncResult.AsyncResult<unknown, unknown>;
}) {
  if (result._tag === "Failure") {
    return <p className="p-3 text-destructive text-sm">{failureMessage(result.cause)}</p>;
  }
  return <p className="p-3 text-muted-foreground text-sm">Loading…</p>;
}
