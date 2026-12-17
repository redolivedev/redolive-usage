# redolive-usage (Token Burn Rate)

Keeps a line just above the message box in Claude Code that shows where you stand on your usage limits, whether you're about to run out, and what you've spent on usage credits. It works in the desktop app's Code tab as well as the terminal, so you don't need a status line command.

```
RO Usage: 5h 62% · resets 3:40pm   Week 31% · resets Mon 9am   Context 34%  [Save to NOTES.md]
```

As things get tight:

```
RO Usage: 5h 78% · ~3:05pm, 35m before reset   Week 31% · resets Mon 9am   Context 72%  [Save to NOTES.md]
RO Usage: 5h 100% · resets 3:40pm   On credits · ~$2.40 this session · ~$38.20 this month   Context 88%  [Save notes and start fresh]
```

## What it shows

- **RO** (Red Olive) starts the band, as plain text so it shows on every surface.

- **5h / Week**: how much of each plan limit is used and when it resets. These are account-wide. Once a window is at least half used, the band works out your average pace in that window. If at that pace you'll run out at least 30 minutes before the reset, the limit turns yellow and shows roughly when you'll run out and how long before the reset that is. Otherwise it just shows the reset time. Plans that report no limits (an API key, a cloud provider) show the session's estimated cost instead.
- **Spend**: a Claude gateway's spend limit, where one is set.
- **On credits**: shows when a 5-hour or weekly limit is used up and the session keeps spending. Usage credits are billed at API rates, the same rates the estimate uses, so the figure is close, but it's still an estimate, not your bill. Your real credit spend is in Settings > Usage on claude.ai (or Organization settings > Usage). If credits aren't turned on, a used-up limit shows "Limit reached".
- **Credits this month**: when you're back under your limits, a dim line keeps this month's credit total, if there is one.
- **Context**: how full the conversation is, measured the way the app measures it: against the window where Claude compacts (400K on Opus 5.5), not the model's whole 1M. It turns yellow at 70% and red at 85%, which is when to save your notes and start a fresh session.

## The notes button

The band always has a button that puts a request in your message box, so you can save your notes before you close a session, not only when the context is filling. It asks Claude to update NOTES.md in two parts. "Where it stands" (today's date, what's done, what's next) is rewritten each time and kept under half a page. "Decisions" gets each new decision as a dated line with the reason, and earlier ones are never deleted or reworded, so a long run doesn't lose them the way a summary of a summary would. You press send. At 85% the button becomes "Save notes and start fresh", which also asks Claude to say when it's safe to start a new session and then to clear the session itself (with the app's clear_session tool, and only where that tool exists; elsewhere type /clear). "Undo clear" in the app brings the old conversation back. If the folder has no NOTES.md, the button offers to start one.

The button appears only in a real project folder, not in a scratch workspace, your home folder or a temp folder.

## The credit ledger

Each session writes one small JSON file to `~/.claude/burn-ledger/<session id>.json` (on Windows, `%USERPROFILE%\.claude\burn-ledger\`). The file holds the session's estimated cost and the part of it that came in while a limit was used up, split by calendar month (local time). Only that session writes its own file, so sessions open side by side don't overwrite each other. The month figure adds up the files.

- It counts from when 0.6.0 was installed. Earlier credit spend isn't included.
- It counts this computer only. claude.ai chat and other computers aren't included.
- Delete the folder to start the count over.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install redolive-usage --marketplace redolivedev/redolive-usage
```

Answer `y` to add the marketplace, then pick a scope (the user scope puts it in every session).

From a shell:

```
claude plugin install redolive-usage --marketplace redolivedev/redolive-usage
```

In the desktop app, where `/plugin` doesn't run: click + next to the prompt box, then Plugins, Add marketplace with `redolivedev/redolive-usage`, then Add plugin. Start a new session to see the band.

Red Olive team members can also install it from the organization's plugin library in Claude.

## Notes

The plugin reads only usage figures Claude Code already has, plus whether the session's folder has a NOTES.md. It writes nothing but its ledger files and the text the notes button puts in your message box. It sends nothing anywhere and runs no commands.
