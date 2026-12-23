# Caxton MD Bot: command list

Send these from your own WhatsApp account, usually in **Message yourself** (they work in any chat, but only you can run them). The default prefix is `.`; change it with `.setprefix !` or on the dashboard. Send `.menu` to see this list in WhatsApp, or `.help <command>` for details.

Every on/off feature has two forms: `.autoviewstatuson` / `.autoviewstatusoff` (or `.autoviewstatus on`).

## 📋 General

| Command | What it does |
|---|---|
| `.menu` | Show all commands |
| `.contact` | Contact details for Caxton Technologies support |
| `.help <command>` | Explain one command, e.g. help remind |
| `.ping` | Check that the bot is alive and how fast it is |
| `.alive` | Uptime, memory and feature status |

## 📡 Status

| Command | What it does |
|---|---|
| `.autoviewstatuson / .autoviewstatusoff` | Turn "Auto-view statuses" on or off |
| `.autolikestatuson / .autolikestatusoff` | Turn "Auto-like statuses" on or off |
| `.savestatuson / .savestatusoff` | Turn "Save statuses to your DM" on or off |
| `.save` | Reply to a status, photo, video or text to copy it to your own chat |

## 🟢 Presence

| Command | What it does |
|---|---|
| `.alwaysonlineon / .alwaysonlineoff` | Turn "Always online" on or off |
| `.autoreadon / .autoreadoff` | Turn "Auto-read messages (blue ticks)" on or off |
| `.autotypingon / .autotypingoff` | Turn "Show "typing…" when you get a message" on or off |
| `.autorecordingon / .autorecordingoff` | Turn "Show "recording…" when you get a message" on or off |
| `.afk <reason>` | Auto-reply to private chats while you are away |
| `.back` | Turn AFK mode off |

## 💬 Chat

| Command | What it does |
|---|---|
| `.antideleteon / .antideleteoff` | Turn "Anti-delete (recover deleted messages)" on or off |
| `.del` | Reply to a message to delete it for everyone (yours, or anyone’s if you are a group admin) |
| `.remind <10m\|2h\|1d> <text>` | Get a reminder in your own chat after a delay (up to 24 days) |
| `.reminders` | List your pending reminders |

## 🖼️ Media

| Command | What it does |
|---|---|
| `.sticker` | Turn an image or short video into a sticker (reply to it, or send it with this as caption) |
| `.pp [@user]` | Get someone’s profile picture (mention them, reply to them, or use in a chat) |

## 👥 Group

| Command | What it does |
|---|---|
| `.tagall [message]` | Mention every member of the group |
| `.hidetag <message>` | Send a message that silently notifies everyone |
| `.groupinfo` | Show details about the current group |

## 🧰 Tools

| Command | What it does |
|---|---|
| `.calc <expression>` | Calculator, e.g. calc (12+8)*3/4 |
| `.time [Region/City]` | Current date and time, e.g. time Africa/Nairobi |
| `.password [length]` | Generate a strong password (sent to your own chat only) |

## 🎲 Fun

| Command | What it does |
|---|---|
| `.flip` | Flip a coin |
| `.dice [sides]` | Roll a dice (default 6 sides) |
| `.8ball <question>` | Ask the magic 8-ball |
| `.choose a \| b \| c` | Pick one option at random |
| `.joke` | A random joke |
| `.fact` | A random fact |
| `.quote` | A motivational quote |

## ⚙️ Settings

| Command | What it does |
|---|---|
| `.settings` | Show every setting and whether it is on |
| `.setprefix <symbol>` | Change the command prefix (1-2 symbols, e.g. ! or #) |
| `.setemoji <emoji>` | Emoji used when auto-liking statuses |
| `.settimezone <Region/City>` | Default timezone for the time command |

## Notes
- Each linked number has its own settings, so the prefix and toggles can differ per number.
- **Reminders** are saved with the number, so they survive a server restart.
- **`.sticker`** needs the optional package `wa-sticker-formatter` (installed by `npm install`). Video stickers also need `ffmpeg` on the server.
- **`.tagall` / `.hidetag`** only work in groups. `.del` removes other people's messages only if you are a group admin.
- **AFK replies** go to private chats only, at most once per contact every 30 minutes.
- **Anti-delete** can only recover messages that arrived while the bot was connected.
- Support: 0798033844 · caxtontechnologies291@gmail.com
- **Custom commands** created by the admin in `/admin` also appear in `.menu` and `.help`, and the admin can switch built-in commands off for everyone.
