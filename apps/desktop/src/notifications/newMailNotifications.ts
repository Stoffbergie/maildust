import * as Effect from "effect/Effect";

import { DesktopMailClient } from "../backend/DesktopMailClient.ts";
import { isHiddenVerification } from "../electron/hiddenVerification.ts";
import { deliverInbound } from "../electron/inbound.ts";
import { readJsonFile, userDataFile, writeJsonFile } from "../electron/jsonFile.ts";
import { readUiStateValue } from "../electron/uiState.ts";
import { MESSAGE_LINK_CHANNEL } from "../ipc/channels.ts";
import { OPEN_INBOX_CHANNEL } from "./channels.ts";
import { electronNotifier, keepEarlierNotifications } from "./electronNotifier.ts";
import { followNewMail, newMailSourceOf } from "./followNewMail.ts";
import { makeNotifiedLedger } from "./notifiedLedger.ts";
import { isConversationInFront, whenNotificationsAsked } from "./notificationSetup.ts";
import { makeRecordingNotifier, type NotificationTarget, type Notifier } from "./notifier.ts";

const LEDGER_FILE = "notified-mail.json";
const RECORDING_FILE = "recorded-notifications.json";

function openTarget(target: NotificationTarget): void {
  if (target._tag === "message") deliverInbound(MESSAGE_LINK_CHANNEL, target.link);
  else deliverInbound(OPEN_INBOX_CHANNEL, null);
}

/** The development verification run records what it would post instead of touching the Mac. */
function recordingToFile(): Notifier {
  const recording = makeRecordingNotifier(() =>
    writeJsonFile(userDataFile(RECORDING_FILE), {
      posted: recording.posted.map((entry) => entry.notification),
      withdrawn: recording.withdrawn,
    }),
  );
  return recording.notifier;
}

/**
 * Posts new-mail notifications from the moment the user lets Maildust notify, over the app's
 * own connection, so they come with the window closed too. Nothing runs before that.
 */
export const keepNewMailNotifications = Effect.gen(function* () {
  yield* Effect.promise(whenNotificationsAsked);
  const client = yield* DesktopMailClient;
  const notifier = isHiddenVerification ? recordingToFile() : electronNotifier;
  const earlier = isHiddenVerification
    ? []
    : yield* Effect.promise(() => keepEarlierNotifications(openTarget));
  const ledger = makeNotifiedLedger({
    read: () => readJsonFile(userDataFile(LEDGER_FILE)),
    write: (value) => writeJsonFile(userDataFile(LEDGER_FILE), value),
  });
  return yield* followNewMail({
    source: newMailSourceOf(client),
    notifier,
    ledger,
    isInFront: isConversationInFront,
    open: openTarget,
    earlier,
    peopleOnly: () => readUiStateValue("notifications.peopleOnly") === true,
  });
}).pipe(Effect.withSpan("desktop.newMailNotifications"));
