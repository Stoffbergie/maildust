import type { DesktopMessageLinkTarget } from "@mailbridge/contracts";

/** What clicking a notification opens: one email, or the inbox for a notification about several. */
export type NotificationTarget =
  | { readonly _tag: "message"; readonly link: DesktopMessageLinkTarget }
  | { readonly _tag: "inbox" };

export interface MailNotification {
  /** Unique per notification; a message's own notification is named after its message link. */
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly body: string;
  /** Notifications with the same thread are stacked together, one conversation per thread. */
  readonly threadId: string | null;
  readonly target: NotificationTarget;
}

/** Where new-mail notifications go: macOS, or a recording for checks that must not touch the Mac. */
export interface Notifier {
  readonly post: (notification: MailNotification, onClick: () => void) => void;
  /** Takes a posted notification away again, from the screen and from Notification Center. */
  readonly withdraw: (id: string) => void;
}

export interface RecordedNotification {
  readonly notification: MailNotification;
  /** Does what clicking the notification would do. */
  readonly click: () => void;
}

/** A notifier that only remembers what it was asked to do. */
export function makeRecordingNotifier(onChange: () => void = () => undefined) {
  const posted: Array<RecordedNotification> = [];
  const withdrawn: Array<string> = [];
  const notifier: Notifier = {
    post: (notification, onClick) => {
      posted.push({ notification, click: onClick });
      onChange();
    },
    withdraw: (id) => {
      withdrawn.push(id);
      onChange();
    },
  };
  return { notifier, posted, withdrawn };
}
