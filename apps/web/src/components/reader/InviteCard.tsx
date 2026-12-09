import type { AttachmentMeta, CalendarInvite, MessageDetail } from "@maildust/contracts";
import { CalendarCheckIcon, CalendarIcon, CalendarPlusIcon, CalendarXIcon } from "lucide-react";

import { displayName } from "~/lib/addresses";
import { deliverAttachment } from "~/lib/attachments";
import { openWebLink } from "~/lib/links";
import { refOf } from "~/state/scopes";

import { Button } from "../ui/button";
import { ICON } from "../ui/icons";
import {
  cancelledInWords,
  invitedInWords,
  inviteFileName,
  isCancelled,
  meetingLabel,
  replyInWords,
  whenInWords,
} from "./inviteWords";

/** The message's files without the calendar parts the invite card stands in for. */
export function filesBesideInvite(detail: MessageDetail): ReadonlyArray<AttachmentMeta> {
  const invite = detail.invite;
  if (invite === undefined) return detail.attachments;
  const shownAsInvite = new Set<string>(invite.attachmentIds);
  return detail.attachments.filter((attachment) => !shownAsInvite.has(attachment.id));
}

function InviteIcon({ invite }: { readonly invite: CalendarInvite }) {
  const props = { ...ICON, className: "mt-0.5 shrink-0 text-icon", "aria-hidden": true };
  if (invite.method !== "reply") {
    if (isCancelled(invite)) return <CalendarXIcon {...props} />;
    return <CalendarIcon {...props} />;
  }
  const declined = invite.attendees.some((attendee) => attendee.response === "declined");
  if (declined) return <CalendarXIcon {...props} />;
  return <CalendarCheckIcon {...props} />;
}

/**
 * The invite's part under a name and type the app chooses, so it always opens in Calendar
 * whatever the sender called the part.
 */
function invitePart(detail: MessageDetail, invite: CalendarInvite): AttachmentMeta {
  const known = detail.attachments.find((attachment) => attachment.id === invite.attachmentId);
  return {
    id: invite.attachmentId,
    fileName: inviteFileName(invite),
    mimeType: "text/calendar",
    size: known?.size ?? 0,
    isInline: false,
    contentId: null,
    isDownloaded: known?.isDownloaded ?? true,
  };
}

function Where({ invite }: { readonly invite: CalendarInvite }) {
  const url = invite.meetingUrl;
  if (url !== null) {
    return (
      <a
        href={url}
        onClick={(event) => {
          event.preventDefault();
          openWebLink(url);
        }}
        className="min-w-0 truncate text-secondary underline decoration-secondary/50 underline-offset-3 hover:text-fg-read"
        title={meetingLabel(invite, url)}
        data-invite-meeting=""
      >
        {meetingLabel(invite, url)}
      </a>
    );
  }
  if (invite.location === null) return null;
  return (
    <p className="select-text truncate text-secondary" title={invite.location}>
      {invite.location}
    </p>
  );
}

function headlineOf(invite: CalendarInvite, title: string, senderName: string): string {
  if (invite.method === "reply") return replyInWords(invite, senderName);
  if (isCancelled(invite)) return cancelledInWords(invite);
  return title;
}

/**
 * A calendar invite above the message body: what, when in the owner's time, where and who, in the
 * attachment chip's quiet fill. Its one action opens the invite in Calendar, which handles the
 * answer; a reply and a cancellation lead with what happened, and a cancellation offers nothing.
 */
export function InviteCard({ detail }: { readonly detail: MessageDetail }) {
  const invite = detail.invite;
  if (invite === undefined) return null;
  const isReply = invite.method === "reply";
  const cancelled = !isReply && isCancelled(invite);
  const title = invite.title === "" ? "Untitled event" : invite.title;
  const headline = headlineOf(invite, title, displayName(detail.summary.from));
  const titleBelow = isReply || cancelled;
  const invited = isReply || cancelled ? null : invitedInWords(invite);
  const actionLabel = isReply ? "Open in Calendar" : "Add to Calendar";
  const ActionIcon = isReply ? CalendarIcon : CalendarPlusIcon;
  const when = whenInWords(invite);
  const whenClass = cancelled ? "text-secondary line-through" : "text-fg-body";
  const repeatClass = cancelled ? "text-secondary line-through" : "text-secondary";
  return (
    <section
      className="mb-5.5 flex max-w-2xl flex-wrap items-start gap-3 rounded-row bg-soft py-3 pr-3 pl-3.5"
      aria-label="Calendar invite"
      data-invite={invite.method}
    >
      <InviteIcon invite={invite} />
      <div className="flex min-w-44 flex-1 flex-col">
        <p
          dir="auto"
          className="select-text wrap-anywhere font-medium text-fg"
          data-invite-headline=""
          data-invite-cancelled={cancelled ? "" : undefined}
        >
          {headline}
        </p>
        {titleBelow ? (
          <p dir="auto" className="select-text wrap-anywhere text-fg-body">
            {title}
          </p>
        ) : null}
        {when === null ? null : (
          <p className={`tabular select-text ${whenClass}`} data-invite-when="">
            {when}
          </p>
        )}
        {invite.repeat === null ? null : <p className={repeatClass}>{invite.repeat}</p>}
        {cancelled ? null : <Where invite={invite} />}
        {invited === null ? null : <p className="wrap-anywhere text-secondary">{invited}</p>}
      </div>
      {cancelled ? null : (
        <Button
          onClick={() =>
            void deliverAttachment(refOf(detail.summary), invitePart(detail, invite), "open")
          }
          className="font-normal"
          data-invite-action=""
        >
          <ActionIcon {...ICON} aria-hidden="true" />
          {actionLabel}
        </Button>
      )}
    </section>
  );
}
