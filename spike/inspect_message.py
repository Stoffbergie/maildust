import email, glob, os, sqlite3, sys, hashlib
root = os.path.expanduser("~/Library/Mail/V10")
database = "file:" + (root + "/MailData/Envelope Index").replace(" ", "%20") + "?mode=ro"
pattern = sys.argv[1]
connection = sqlite3.connect(database, uri=True)
rows = connection.execute("""select m.ROWID, s.subject, b.url, a.address, a.comment, m.conversation_id,
  ifnull((select group_concat(lb.url) from labels l join mailboxes lb on l.mailbox_id=lb.ROWID where l.message_id=m.ROWID),'')
  from messages m join subjects s on m.subject=s.ROWID join mailboxes b on m.mailbox=b.ROWID join addresses a on m.sender=a.ROWID
  where s.subject like ? and b.url not like 'local:%' order by m.ROWID""", (pattern,)).fetchall()
for rowid, subject, url, sender_address, sender_name, conversation, labels in rows:
    box = urllib_box = url.split("/", 3)[-1].replace("%20", " ").replace("%5B", "[").replace("%5D", "]")
    label_names = ",".join(l.rsplit("/", 1)[-1].replace("%20", " ") for l in labels.split(",") if l)
    hits = glob.glob(f"{root}/**/{rowid}.emlx", recursive=True) + glob.glob(f"{root}/**/{rowid}.partial.emlx", recursive=True)
    print(f"== row {rowid} | {subject} | {url[:4]} {box} [{label_names}] | index sender: {sender_name} <{sender_address}> | conversation {conversation}")
    if not hits:
        print("   no file on disk yet"); continue
    raw = open(hits[0], "rb").read(); length = int(raw.split(b"\n", 1)[0]); message = email.message_from_bytes(raw.split(b"\n", 1)[1][:length])
    for header in ("From", "Sender", "To", "Cc", "Bcc", "Resent-From", "Resent-To", "Resent-Cc", "Resent-Bcc", "Delivered-To", "In-Reply-To", "References", "Message-Id", "Subject"):
        values = message.get_all(header)
        if values: print(f"   {header}: {' || '.join(str(v) for v in values)[:160]}")
    print("   received hops:", len(message.get_all("Received") or []), "| auth:", (message.get("Authentication-Results") or "")[:110].replace("\n", " "))
    print("   structure:", [p.get_content_type() + (":" + p.get_filename() if p.get_filename() else "") for p in message.walk()])
    for part in message.walk():
        if part.is_multipart(): continue
        data = part.get_payload(decode=True) or b""
        if part.get_filename():
            print(f"   attachment {part.get_filename()}: {len(data)} bytes sha256 {hashlib.sha256(data).hexdigest()[:16]}")
        else:
            print("   ", part.get_content_type(), "::", repr(data.decode(part.get_content_charset() or "utf-8", "replace")[:230]))
    print("   wrapper/blockquote:", b"blockquote" in raw.lower() or b"URLShareWrapper" in raw, "| auto signature:", b"Solvitur" in raw)
