on run argv
	set mailboxPath to item 1 of argv
	set expectedName to item 2 of argv
	tell application "System Events" to tell process "Mail"
		if (count of sheets of window 1) is 0 then
			tell application "Mail" to set selected mailboxes of message viewer 1 to {mailbox mailboxPath}
			delay 0.2
			set deleteItem to menu item "Delete Mailbox…" of menu "Mailbox" of menu bar 1
			if not (enabled of deleteItem) then return "menu disabled"
			click deleteItem
			delay 0.5
		end if
		set promptSheet to sheet 1 of window 1
		set promptText to value of static text 1 of promptSheet
		if promptText does not contain ("“" & expectedName & "”") then
			click button "Cancel" of promptSheet
			return "cancelled, unexpected prompt: " & promptText
		end if
		click button "Delete" of promptSheet
		return "deleted " & expectedName
	end tell
end run
