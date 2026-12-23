# Caxton MD Bot: setup guide (step by step)

## Part 1. One-time setup on your computer

### 1.1 Install the tools
1. **Node.js 18 or newer**: download the LTS version from https://nodejs.org and install it.
2. **Git**: download from https://git-scm.com and install it (needed by one of the libraries).
3. Open a terminal and check both work:
   ```
   node -v
   git --version
   ```
   (Windows: press the Windows key, type `cmd`, Enter. Mac: Cmd+Space, type Terminal. Android: use Termux and run `pkg install nodejs git`.)

### 1.2 Put the project in a folder
1. Unzip `caxton-md-bot.zip`. You get a folder called `caxton-md-bot`.
2. Open a terminal **inside** that folder.
   - Windows: open the folder, click the address bar, type `cmd`, press Enter.
   - Mac: type `cd ` then drag the folder into Terminal and press Enter.

### 1.3 Install the libraries
```
npm install
```
Wait 1 to 3 minutes. Yellow "warn" lines are normal.

### 1.4 Create your settings file (`.env`)
1. In the folder, make a copy of `.env.example` and name the copy exactly `.env` (nothing before the dot, no .txt at the end).
   - Windows tip: in File Explorer turn on View → Show → File name extensions so you can see the real name.
2. Open `.env` in Notepad (or any text editor) and fill in:
   - `JWT_SECRET`: create one by running this in the terminal and pasting the long result:
     ```
     node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
     ```
   - `SMTP_PASS`: your **Gmail App Password** (see 1.5). 16 letters, no spaces.
   - Leave `SMTP_USER` and `ADMIN_EMAILS` as caxtontechnologies291@gmail.com unless you want a different admin email.
3. Save the file. **Never share `.env` and never upload it to GitHub or send it in chat.**

### 1.5 Create a Gmail App Password (for sending the verification emails)
1. Sign in to caxtontechnologies291@gmail.com.
2. Turn on **2-Step Verification** at https://myaccount.google.com/security (required by Google).
3. Open https://myaccount.google.com/apppasswords and create an app password named "Caxton MD Bot".
4. Google shows 16 letters. Copy them into `SMTP_PASS` in your `.env` file.
5. If a password is ever exposed (for example pasted in a chat), delete it on the same page and create a new one.

### 1.6 Start the website
```
node server.js
```
You should see `Caxton MD Bot listening on 3000`. Leave this window open. Open **http://localhost:3000** in your browser.

If you left `SMTP_PASS` empty while testing, the verification code is printed in this terminal window instead of emailed.

## Part 2. Create your admin account
1. On the site, click **Create account**.
2. Use the email that is in `ADMIN_EMAILS` (caxtontechnologies291@gmail.com), choose a password, tick the box, click **Create account**.
3. Check that inbox for the 6-digit code, type it in, and you are in.
4. A small **Admin** button now appears at the top of your dashboard. It opens the admin console at `/admin`.

## Part 3. Link a WhatsApp number
1. On your dashboard, type the number with country code, digits only (Kenya: `2547XXXXXXXX`, no `+`, no leading `0`) and click **Get pairing code**.
2. On that phone: WhatsApp → Settings → **Linked devices** → **Link a device** → **Link with phone number instead** → type the code.
3. The card turns green ("Connected") and the bot sends a welcome message to that number's own chat.
4. In WhatsApp, open **Message yourself** and send `.menu` to see all commands.
5. Add more numbers the same way (up to 5 per account). Each has its own settings.

## Part 4. Using the admin console (`/admin`)
- **Stats**: users, verified, waiting for email code, suspended, numbers linked, bots connected, server memory.
- **Users**: search by email or phone number. For each user:
  - **Numbers** shows each linked number and lets you remove one (optionally blocking it).
  - **Suspend** logs them out and stops all their bots immediately. They see a message with your contact details. **Unsuspend** restores everything.
  - **Delete** removes the account and erases its data. Tick "block" to also stop that email and those numbers signing up or linking again.
- **Blocklist**: view blocked emails and numbers, remove a block with the ×, or block one by hand.
- **Recent admin activity**: a log of who did what and when.
- Admin accounts cannot be suspended or deleted from the console.

## Part 4b. Adding bot features from the admin console
In `/admin`, scroll to **Bot features**. You can add commands without touching any code, and they go live for every linked number immediately (no restart).

**Add a command**
1. Click **+ Add command**. To see how it works, pick one under "Start from an example" (rules, greeting, weather, random joke, cat picture) and it fills the form for you.
2. Choose what it does:
   - **Send a text reply**: a fixed message, which can include placeholders.
   - **Send a picture**: a picture from a link, with an optional caption.
   - **Look something up on the web**: fetches a web address and shows the answer (for example the weather).
3. Give it a **name** (people type `.name`), a short **description**, and how it's typed (for the menu), for example `weather <city>`. Tick "Needs text after the command" if it can't work without it.
4. Use **Preview** to test it before saving. Then click **Save command**.

**Placeholders you can use in the reply**
| Write this | It becomes |
|---|---|
| `{args}` | what the user typed after the command |
| `{prefix}` | the user's command prefix, e.g. `.` |
| `{date}` `{time}` | today's date and the time (in the user's timezone) |
| `{me}` | the owner's WhatsApp number |
| `{pick:one\|two\|three}` | one of the options, chosen at random |
| `{text}` | the whole answer from a web lookup |
| `{json.field.name}` | one field from a lookup that answers in JSON, e.g. `{json.setup}` or `{json.list[0].name}` |

For web lookups, put `{args}` in the address where the user's text should go, for example `https://wttr.in/{args}?format=3`. Only public https/http addresses work (private or internal addresses are blocked for safety), answers must arrive within 8 seconds and be under 200 KB, and the third-party service must stay online, so test with Preview.

**Manage commands**
- The switch next to each command turns it on or off instantly. **Edit** changes it, **Delete** removes it.
- New commands appear in `.menu`, `.help <name>` and every user's dashboard command list, under the menu section you picked (the "Custom" section is for anything else).
- Names can't clash with built-in commands or with each other.

**Turn built-in commands off for everyone**
Open **Built-in commands** and flip any switch off. That command stops working for all users and disappears from the menu. If you switch off a feature like `autolikestatus`, the feature itself stops running for everyone, even for users who had it on. `menu`, `help` and `contact` always stay on. This is handy if a feature is being abused or WhatsApp starts restricting accounts that use it.

## Part 5. Putting it online (so anyone can use a link)
The site must run on a server that stays on 24/7 (it cannot run on Netlify or Vercel). A small VPS (about $5 a month from Hetzner, DigitalOcean, Contabo and others) works.

1. **Create an Ubuntu server** and note its IP address. Log in with SSH.
2. **Install the tools**
   ```
   sudo apt update && sudo apt install -y git curl unzip
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt install -y nodejs
   ```
3. **Upload the project** (the zip, with FileZilla/SFTP or `scp`), then:
   ```
   unzip caxton-md-bot.zip && cd caxton-md-bot && npm install
   ```
4. **Create `.env` on the server** (`nano .env`, paste your values), and add this line: `NODE_ENV=production`
5. **Keep it running** with PM2:
   ```
   sudo npm install -g pm2
   pm2 start server.js --name caxton-md-bot
   pm2 save && pm2 startup
   ```
   (run the command that `pm2 startup` prints)
6. **Get a domain** and point its A record to the server IP.
7. **Add free HTTPS** with Caddy: install it (https://caddyserver.com/docs/install), then put this in `/etc/caddy/Caddyfile` and run `sudo systemctl reload caddy`:
   ```
   yourdomain.com {
       reverse_proxy localhost:3000
   }
   ```
8. Share `https://yourdomain.com`. Admin console: `https://yourdomain.com/admin`.

### Backups
Everything that matters is in the `data` folder (accounts and WhatsApp logins). Copy it regularly. Losing it means everyone has to sign up and link again. Keep backups private: they contain WhatsApp session keys.

### Updating later
Stop the bot (`pm2 stop caxton-md-bot`), replace the code files but **keep** `data` and `.env`, run `npm install`, then `pm2 restart caxton-md-bot`. Users stay linked.

## Troubleshooting
| Problem | Fix |
|---|---|
| `Set JWT_SECRET...` | `.env` is missing, misnamed (`.env.txt`), or JWT_SECRET is empty/too short |
| `npm install` errors about git | Install Git, reopen the terminal, try again |
| No email arrives | Check spam; check `SMTP_PASS` (App Password, no spaces) and that 2-Step Verification is on; watch the terminal for `OTP email failed` |
| "Email service is not configured" | You set `NODE_ENV=production` without the `SMTP_*` values |
| Cannot open /admin or "Admins only" | Log in with the email listed in `ADMIN_EMAILS`, and restart the server after changing `.env` |
| "Couldn't link device" on the phone | Use the code quickly, same number as the phone, update WhatsApp, remove old linked devices (max 4), and check the terminal log lines |
| Port in use | Add `PORT=3001` to `.env` |

## Things to keep in mind
- This uses an unofficial WhatsApp method, so WhatsApp can restrict numbers that use it. Tell your users.
- Each user gives your server access to their WhatsApp. Protect the server, the `data` folder and `.env`.
- Each linked number uses roughly 50 to 100 MB of memory. Raise `MAX_SESSIONS` only if the server can handle it.
- Gmail allows roughly 500 emails per day. If you outgrow it, switch the `SMTP_*` values to a mail service like Brevo or Resend.
