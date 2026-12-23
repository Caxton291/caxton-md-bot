# Caxton MD Bot

A website where people sign up (email verified with a code), link one or more WhatsApp numbers with a pairing code, and control their bot from a dashboard or from WhatsApp itself. Includes an admin console to review signups, suspend or delete abusers, block emails or numbers, and add or switch off bot commands without coding.

Support: 0798033844 · caxtontechnologies291@gmail.com · Powered by Caxton Technologies

**Start with `SETUP-GUIDE.md`**: it walks through everything step by step.

## Folder layout
```
caxton-md-bot/
├── server.js      website + API (signup, OTP, dashboard, admin)
├── manager.js     one WhatsApp connection per linked number
├── bot.js         commands and features
├── db.js          stores users, numbers, blocklist, admin log
├── mailer.js      sends the verification emails
├── config.js      name, contact details, limits
├── safefetch.js   safe web requests for admin-made lookup commands
├── package.json   .env.example   COMMANDS.md   SETUP-GUIDE.md
└── public/
    ├── index.html   login + user dashboard
    ├── admin.html   admin console (/admin)
    └── logo and icon images
```

## Rules the signup enforces
- The email must belong to a real domain that can receive mail, and disposable inboxes are blocked.
- The account is only created after the 6-digit code from the email is entered (10 minutes, 5 attempts, resend every 60 seconds).
- One account per email. `a.b+x@gmail.com` and `ab@gmail.com` are the same email.
- Unverified sign-ups are deleted after 24 hours.
- Each account links up to `MAX_NUMBERS_PER_USER` numbers (default 5); a WhatsApp number can belong to only one account.
