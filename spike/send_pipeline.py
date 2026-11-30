import os, sqlite3, subprocess, time, urllib.parse, uuid
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

ROOT = os.path.dirname(os.path.abspath(__file__))
DATABASE = "file:" + os.path.expanduser("~/Library/Mail/V10/MailData/Envelope Index").replace(" ", "%20") + "?mode=ro"
DELETE_SCRIPT = os.path.join(ROOT, "delete-mailbox.applescript")

def run_script(script, arguments=()):
    result = subprocess.run(["osascript", "-e", script, *arguments], capture_output=True, text=True, timeout=90)
    return result.returncode, (result.stdout + result.stderr).strip()

def query(sql, parameters=()):
    connection = sqlite3.connect(DATABASE, uri=True)
    rows = connection.execute(sql, parameters).fetchall()
    connection.close()
    return rows

def build_message(sender, to, cc, subject, text, html=None, attachments=(), extra_headers=None, header_to=None):
    message = EmailMessage()
    message["From"] = sender
    message["To"] = ", ".join(header_to if header_to is not None else to)
    if cc:
        message["Cc"] = ", ".join(cc)
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = make_msgid(domain=sender.split("@")[1])
    for name, value in (extra_headers or {}).items():
        message[name] = value
    message.set_content(text)
    if html is not None:
        message.add_alternative(html, subtype="html")
    for filename, maintype, subtype, data in attachments:
        message.add_attachment(data, maintype=maintype, subtype=subtype, filename=filename)
    return message

def import_message(message):
    name = "MailBridge" + uuid.uuid4().hex[:8]
    package = os.path.join(ROOT, "outgoing", name + ".mbox")
    os.makedirs(package, exist_ok=True)
    payload = message.as_bytes().replace(b"\r\n", b"\n")
    separator = b"From MAILER-DAEMON " + time.strftime("%a %b %d %H:%M:%S %Y").encode() + b"\n"
    with open(os.path.join(package, "mbox"), "wb") as handle:
        handle.write(separator + payload + b"\n")
    run_script('tell application "Mail" to import Mail mailbox at (POSIX file "%s")' % package)
    deadline = time.time() + 15
    while time.time() < deadline:
        rows = query("select b.url from mailboxes b where b.url like ? and (select count(*) from messages m where m.mailbox=b.ROWID) > 0", ("local:%/" + name,))
        if rows:
            return urllib.parse.unquote(rows[0][0].split("/", 3)[3])
        time.sleep(0.02)
    return None

def redirect_and_send(path, sender, to, cc=(), bcc=()):
    lines = ['tell application "Mail"', 'set src to first message of mailbox "%s"' % path, "set r to redirect src without opening window"]
    for kind, addresses in (("to", to), ("cc", cc), ("bcc", bcc)):
        for address in addresses:
            lines.append('tell r to make new %s recipient at end of %s recipients with properties {address:"%s"}' % (kind, kind, address))
    lines += ['set sender of r to "%s"' % sender, "set senderUsed to sender of r", "set sent to send r", 'return (sent as text) & " sender=" & senderUsed', "end tell"]
    return run_script("\n".join(lines))

def delete_folder(path):
    parent = path.split("/")[0]
    result = subprocess.run(["osascript", DELETE_SCRIPT, parent, parent], capture_output=True, text=True, timeout=60)
    return (result.stdout + result.stderr).strip()

def send(sender, to, cc=(), bcc=(), subject="send test", text="test\n", html=None, attachments=(), extra_headers=None, header_to=None, cleanup=True):
    timings = {}
    started = time.time()
    message = build_message(sender, list(to), list(cc), subject, text, html, attachments, extra_headers, header_to)
    path = import_message(message)
    timings["import"] = (time.time() - started) * 1000
    if path is None:
        return {"ok": False, "error": "import did not appear", "timings": timings}
    mark = time.time()
    code, output = redirect_and_send(path, sender, to, cc, bcc)
    timings["send"] = (time.time() - mark) * 1000
    cleanup_result = None
    if cleanup:
        mark = time.time()
        cleanup_result = delete_folder(path)
        timings["cleanup"] = (time.time() - mark) * 1000
    return {"ok": code == 0 and output.startswith("true"), "output": output, "cleanup": cleanup_result, "timings": timings, "message_id": message["Message-ID"], "path": path}
