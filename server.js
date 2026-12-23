// Load settings from a .env file next to this script (no extra package needed).
try {
  const lines = require('fs').readFileSync(require('path').join(__dirname, '.env'), 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
} catch {}

const crypto = require('crypto');
const path = require('path');
const dns = require('dns').promises;
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const cfg = require('./config');
const db = require('./db');
const mgr = require('./manager');
const mailer = require('./mailer');
const { listCommands, listBuiltins, previewCustom, isBuiltinName, CATEGORY_NAMES, PROTECTED_COMMANDS } = require('./bot');
const safefetch = require('./safefetch');

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 16) {
  console.error('Set JWT_SECRET to a long random string (16+ chars).');
  process.exit(1);
}
const PORT = process.env.PORT || 3000;
const MAX_SESSIONS = parseInt(process.env.MAX_SESSIONS || '50', 10);
// Admins are regular verified accounts whose email is listed in ADMIN_EMAILS (comma separated).
const ADMIN_KEYS = new Set(
  (process.env.ADMIN_EMAILS || cfg.EMAIL).split(',').map((e) => e.trim()).filter(Boolean).map((e) => db.emailKey(e))
);
const isAdmin = (u) => ADMIN_KEYS.has(u.emailKey);
const PROD = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 40 });
const signupLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 });
const otpLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 12 });
const linkLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 15 });

// ---------------------------------------------------------------- helpers
const DISPOSABLE = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', '10minutemail.com', '10minutemail.net',
  'tempmail.com', 'temp-mail.org', 'temp-mail.io', 'yopmail.com', 'yopmail.net', 'trashmail.com',
  'getnada.com', 'sharklasers.com', 'dispostable.com', 'maildrop.cc', 'throwawaymail.com',
  'fakeinbox.com', 'mintemail.com', 'mohmal.com', 'emailondeck.com', 'tempail.com', 'moakt.com',
  'mailnesia.com', 'burnermail.io', 'discard.email', 'tempinbox.com', 'spamgourmet.com', 'tmpmail.org',
  'mytemp.email', 'mailcatch.com', 'inboxkitten.com', 'tempr.email', 'fakemail.net', 'emailfake.com',
]);

async function domainCanReceiveMail(domain) {
  try {
    const mx = await dns.resolveMx(domain);
    return mx.length > 0;
  } catch (e) {
    if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') {
      try { await dns.resolve4(domain); return true; } catch { return false; }
    }
    return true; // temporary DNS trouble: don't block a possibly real user
  }
}

function issueCookie(res, userId) {
  const token = jwt.sign({ id: userId }, SECRET, { expiresIn: '30d' });
  res.cookie('token', token, { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 30 * 24 * 3600 * 1000 });
}

function auth(req, res, next) {
  try {
    const { id } = jwt.verify(req.cookies.token, SECRET);
    const user = db.findById(id);
    if (!user || !user.verified) throw new Error('no user');
    if (user.suspended) {
      return res.status(403).json({
        suspended: true,
        error: `Your account has been suspended. Please contact ${cfg.EMAIL} or ${cfg.PHONE_DISPLAY}.`,
      });
    }
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: 'Please log in.' });
  }
}

function adminAuth(req, res, next) {
  auth(req, res, () => {
    if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admins only.' });
    next();
  });
}

// number owned by the logged-in user, or 404
function ownNumber(req, res) {
  const n = req.user.numbers.find((x) => x.id === req.params.id);
  if (!n) { res.status(404).json({ error: 'Number not found.' }); return null; }
  return n;
}

function numberStatus(n) {
  const s = mgr.getState(n.id).status;
  if (s === 'idle') return n.linked ? 'connecting' : 'unlinked';
  return s;
}

const maskPhone = (p) => (p ? p.slice(0, 4) + '••••' + p.slice(-2) : 'WhatsApp number');

function publicNumber(n) {
  const st = mgr.getState(n.id);
  let status = st.status;
  if (status === 'idle' && n.linked) status = 'connecting'; // resuming after a server restart
  if (status === 'idle' && !n.linked) status = 'unlinked';
  return {
    id: n.id,
    phone: maskPhone(n.phone),
    status,
    code: st.code,
    error: st.error,
    settings: { ...db.DEFAULTS, ...n.settings },
  };
}

// ---------------------------------------------------------------- OTP
const OTP_TTL = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_COOLDOWN = 60 * 1000;
const hashOtp = (userId, code) => crypto.createHash('sha256').update(`${userId}:${code}:${SECRET}`).digest('hex');

async function issueOtp(user) {
  const now = Date.now();
  if (user.otp && now - user.otp.sentAt < OTP_COOLDOWN) {
    const wait = Math.ceil((OTP_COOLDOWN - (now - user.otp.sentAt)) / 1000);
    throw Object.assign(new Error(`A code was just sent. You can request another in ${wait}s.`), { status: 429 });
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await mailer.sendOtp(user.email, code); // only store the code if the email really went out
  db.update(user.id, { otp: { hash: hashOtp(user.id, code), exp: now + OTP_TTL, attempts: 0, sentAt: now } });
}

// ---------------------------------------------------------------- public
app.get('/api/config', (req, res) => {
  res.json({
    name: cfg.NAME, company: cfg.COMPANY, tagline: cfg.TAGLINE,
    phone: cfg.PHONE_DISPLAY, phoneIntl: cfg.PHONE_INTL, email: cfg.EMAIL, maxNumbers: cfg.MAX_NUMBERS,
  });
});

app.post('/api/signup', signupLimiter, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (req.body.consent !== true) return res.status(400).json({ error: 'You must accept the terms to continue.' });

  const domain = email.split('@')[1];
  if (DISPOSABLE.has(domain)) return res.status(400).json({ error: 'Please use a real, permanent email address (temporary inboxes are not allowed).' });
  if (!(await domainCanReceiveMail(domain))) return res.status(400).json({ error: 'That email domain cannot receive mail. Please check the spelling.' });

  const key = db.emailKey(email);
  if (db.isEmailBanned(key)) return res.status(403).json({ error: `This email can't be used to register. Contact ${cfg.EMAIL} if you think this is a mistake.` });
  let user = db.findByEmailKey(key);
  if (user?.verified) return res.status(409).json({ error: 'An account with this email already exists. Please log in.' });

  const hash = await bcrypt.hash(password, 11);
  const existing = !!user;
  if (user) user = db.update(user.id, { hash, email });
  else {
    user = db.create({
      id: crypto.randomUUID(), email, emailKey: key, hash, verified: false, otp: null, numbers: [],
      consentAt: new Date().toISOString(), createdAt: new Date().toISOString(),
    });
  }

  try {
    await issueOtp(user);
  } catch (e) {
    if (e.status === 429 && existing) return res.json({ needsVerification: true, email: user.email, message: e.message });
    if (!existing) db.remove(user.id);
    console.error('OTP email failed:', e.message);
    return res.status(502).json({ error: 'We could not send the verification email. Check the address and try again.' });
  }
  res.json({ needsVerification: true, email: user.email });
});

app.post('/api/verify', authLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  const user = db.findByEmailKey(db.emailKey(email || 'x@x'));
  if (!user) return res.status(400).json({ error: 'Invalid or expired code.' });
  if (user.verified) return res.status(400).json({ error: 'This email is already verified. Please log in.' });
  if (!user.otp || Date.now() > user.otp.exp) return res.status(400).json({ error: 'That code has expired. Request a new one.' });
  if (user.otp.attempts >= OTP_MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
  if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter the 6-digit code.' });

  const ok = crypto.timingSafeEqual(Buffer.from(hashOtp(user.id, code)), Buffer.from(user.otp.hash));
  if (!ok) {
    db.update(user.id, { otp: { ...user.otp, attempts: user.otp.attempts + 1 } });
    return res.status(400).json({ error: 'Incorrect code. Please try again.' });
  }
  db.update(user.id, { verified: true, otp: null, verifiedAt: new Date().toISOString(), lastLoginAt: new Date().toISOString() });
  issueCookie(res, user.id);
  res.json({ ok: true });
});

app.post('/api/resend-otp', otpLimiter, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const user = email ? db.findByEmailKey(db.emailKey(email)) : null;
  if (!user || user.verified) return res.json({ ok: true }); // don't reveal which emails exist
  try {
    await issueOtp(user);
    res.json({ ok: true });
  } catch (e) {
    if (e.status === 429) return res.status(429).json({ error: e.message });
    console.error('OTP resend failed:', e.message);
    res.status(502).json({ error: 'We could not send the email. Please try again shortly.' });
  }
});

app.post('/api/login', authLimiter, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const user = email ? db.findByEmailKey(db.emailKey(email)) : null;
  const ok = user && (await bcrypt.compare(String(req.body.password || ''), user.hash));
  if (!ok) return res.status(401).json({ error: 'Wrong email or password.' });
  if (!user.verified) {
    issueOtp(user).catch(() => {}); // best effort: send a fresh code
    return res.status(403).json({ needsVerification: true, email: user.email, error: 'Please verify your email first. We sent you a code.' });
  }
  if (user.suspended) {
    return res.status(403).json({ suspended: true, error: `Your account has been suspended. Please contact ${cfg.EMAIL} or ${cfg.PHONE_DISPLAY}.` });
  }
  db.update(user.id, { lastLoginAt: new Date().toISOString() });
  issueCookie(res, user.id);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- account
app.get('/api/me', auth, (req, res) => {
  res.json({
    email: req.user.email,
    isAdmin: isAdmin(req.user),
    maxNumbers: cfg.MAX_NUMBERS,
    numbers: req.user.numbers.map(publicNumber),
  });
});

app.get('/api/commands', auth, (req, res) => {
  const n = req.user.numbers.find((x) => x.id === req.query.number);
  res.json(listCommands(n?.settings?.prefix || db.DEFAULTS.prefix, db.features()));
});

// add a number and start linking
app.post('/api/numbers', auth, linkLimiter, async (req, res) => {
  const phone = String(req.body.phone || '').replace(/\D/g, '');
  if (phone.length < 8 || phone.length > 15) return res.status(400).json({ error: 'Enter the number with country code, digits only.' });
  if (phone.startsWith('0')) return res.status(400).json({ error: 'Start with the country code, not 0 (Kenya: 2547XXXXXXXX).' });
  if (req.user.numbers.length >= cfg.MAX_NUMBERS) return res.status(400).json({ error: `You can link up to ${cfg.MAX_NUMBERS} numbers.` });
  if (db.isPhoneBanned(phone)) return res.status(403).json({ error: `This number can't be linked. Contact ${cfg.EMAIL} for help.` });
  if (db.phoneInUse(phone)) return res.status(409).json({ error: 'That number is already linked to an account.' });

  const number = db.addNumber(req.user.id, {
    id: crypto.randomUUID(), phone, linked: false, welcomed: false,
    settings: { ...db.DEFAULTS }, createdAt: new Date().toISOString(),
  });
  try {
    const st = await mgr.startLink(number.id, phone);
    if (!st.code) throw new Error(st.error || 'Could not get a code. Try again.');
    res.json({ id: number.id, code: st.code });
  } catch (e) {
    await mgr.destroy(number.id, true);
    db.removeNumber(number.id);
    res.status(502).json({ error: e.message });
  }
});

// new code for a number that is not linked yet
app.post('/api/numbers/:id/relink', auth, linkLimiter, async (req, res) => {
  const n = ownNumber(req, res); if (!n) return;
  if (!n.phone) return res.status(400).json({ error: 'Remove this number and add it again.' });
  try {
    const st = await mgr.startLink(n.id, n.phone);
    if (!st.code) throw new Error(st.error || 'Could not get a code. Try again.');
    res.json({ code: st.code });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

app.post('/api/numbers/:id/settings', auth, async (req, res) => {
  const n = ownNumber(req, res); if (!n) return;
  const { key, value } = req.body;
  const bools = ['autoview', 'autolike', 'alwaysonline', 'antidelete', 'savestatus', 'autoread', 'autotyping', 'autorecording'];
  const patch = { ...n.settings };
  if (bools.includes(key) && typeof value === 'boolean') patch[key] = value;
  else if (key === 'likeEmoji' && typeof value === 'string' && value.length > 0 && value.length <= 8) patch[key] = value;
  else if (key === 'prefix' && typeof value === 'string' && /^[^\sA-Za-z0-9]{1,2}$/.test(value)) patch[key] = value;
  else return res.status(400).json({ error: 'Invalid setting.' });
  db.updateNumber(n.id, { settings: patch });
  if (key === 'alwaysonline') mgr.setPresence(n.id, value);
  res.json({ ok: true });
});

app.delete('/api/numbers/:id', auth, async (req, res) => {
  const n = ownNumber(req, res); if (!n) return;
  await mgr.unlink(n.id);
  db.removeNumber(n.id);
  res.json({ ok: true });
});

app.post('/api/delete-account', auth, async (req, res) => {
  for (const n of [...req.user.numbers]) await mgr.unlink(n.id);
  db.remove(req.user.id);
  res.clearCookie('token');
  res.json({ ok: true });
});


// ---------------------------------------------------------------- admin
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

const adminUserView = (u) => ({
  id: u.id,
  email: u.email,
  verified: !!u.verified,
  suspended: !!u.suspended,
  suspendReason: u.suspendReason || '',
  suspendedAt: u.suspendedAt || null,
  createdAt: u.createdAt,
  lastLoginAt: u.lastLoginAt || null,
  isAdmin: isAdmin(u),
  numbers: u.numbers.map((n) => ({
    id: n.id,
    phone: n.phone || '(unknown)',
    linked: n.linked,
    status: u.suspended ? 'suspended' : numberStatus(n),
  })),
});

app.get('/api/admin/stats', adminAuth, (req, res) => {
  const users = db.all();
  const m = mgr.stats();
  res.json({
    users: users.length,
    verified: users.filter((u) => u.verified).length,
    unverified: users.filter((u) => !u.verified).length,
    suspended: users.filter((u) => u.suspended).length,
    numbers: users.reduce((a, u) => a + u.numbers.length, 0),
    connected: m.connected,
    sessions: m.active,
    maxSessions: MAX_SESSIONS,
    memoryMb: Math.round(process.memoryUsage().rss / 1048576),
    uptimeSec: Math.round(process.uptime()),
    blockedEmails: db.banned().emails.length,
    blockedPhones: db.banned().phones.length,
  });
});

app.get('/api/admin/users', adminAuth, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  let list = db.all();
  if (q) list = list.filter((u) => u.email.toLowerCase().includes(q) || u.numbers.some((n) => (n.phone || '').includes(q)));
  list = [...list].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 300);
  res.json(list.map(adminUserView));
});

function adminTarget(req, res) {
  const u = db.findById(req.params.id);
  if (!u) { res.status(404).json({ error: 'User not found.' }); return null; }
  if (isAdmin(u)) { res.status(400).json({ error: "Admin accounts can't be changed here." }); return null; }
  return u;
}

app.post('/api/admin/users/:id/suspend', adminAuth, async (req, res) => {
  const u = adminTarget(req, res); if (!u) return;
  const reason = String(req.body.reason || '').slice(0, 200);
  db.update(u.id, { suspended: true, suspendedAt: new Date().toISOString(), suspendReason: reason });
  for (const n of u.numbers) await mgr.pause(n.id); // bots stop, but logins are kept so you can restore them
  db.addAudit({ admin: req.user.email, action: 'suspend', target: u.email, detail: reason });
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/unsuspend', adminAuth, async (req, res) => {
  const u = adminTarget(req, res); if (!u) return;
  db.update(u.id, { suspended: false, suspendedAt: null, suspendReason: '' });
  for (const n of u.numbers) mgr.resume(n.id).catch(() => {});
  db.addAudit({ admin: req.user.email, action: 'unsuspend', target: u.email });
  res.json({ ok: true });
});

app.delete('/api/admin/users/:id', adminAuth, async (req, res) => {
  const u = adminTarget(req, res); if (!u) return;
  const block = req.body?.block === true;
  for (const n of [...u.numbers]) await mgr.unlink(n.id);
  if (block) {
    db.ban('emails', u.emailKey);
    u.numbers.forEach((n) => n.phone && db.ban('phones', n.phone));
  }
  db.remove(u.id);
  db.addAudit({ admin: req.user.email, action: block ? 'delete+block' : 'delete', target: u.email });
  res.json({ ok: true });
});

app.delete('/api/admin/numbers/:id', adminAuth, async (req, res) => {
  const f = db.findNumber(req.params.id);
  if (!f) return res.status(404).json({ error: 'Number not found.' });
  if (isAdmin(f.user)) return res.status(400).json({ error: "Admin accounts can't be changed here." });
  const block = req.body?.block === true;
  await mgr.unlink(f.number.id);
  if (block && f.number.phone) db.ban('phones', f.number.phone);
  db.removeNumber(f.number.id);
  db.addAudit({ admin: req.user.email, action: block ? 'remove-number+block' : 'remove-number', target: `${f.number.phone || '?'} (${f.user.email})` });
  res.json({ ok: true });
});

app.get('/api/admin/blocked', adminAuth, (req, res) => res.json(db.banned()));

app.post('/api/admin/blocked', adminAuth, (req, res) => {
  const type = req.body.type;
  let value = String(req.body.value || '').trim().toLowerCase();
  if (type === 'emails') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) return res.status(400).json({ error: 'Enter a valid email.' });
    value = db.emailKey(value);
  } else if (type === 'phones') {
    value = value.replace(/\D/g, '');
    if (value.length < 8 || value.length > 15) return res.status(400).json({ error: 'Enter the number with country code, digits only.' });
  } else return res.status(400).json({ error: 'Invalid type.' });
  db.ban(type, value);
  db.addAudit({ admin: req.user.email, action: 'block', target: value });
  res.json({ ok: true });
});

app.delete('/api/admin/blocked', adminAuth, (req, res) => {
  const { type, value } = req.body || {};
  if (!['emails', 'phones'].includes(type) || typeof value !== 'string') return res.status(400).json({ error: 'Invalid request.' });
  db.unban(type, value);
  db.addAudit({ admin: req.user.email, action: 'unblock', target: value });
  res.json({ ok: true });
});

app.get('/api/admin/audit', adminAuth, (req, res) => res.json(db.audit().slice(0, 100)));


// ---------------------------------------------------------------- admin: bot features
const CUSTOM_LIMIT = 100;
const NAME_RE = /^[a-z][a-z0-9]{1,19}$/;

// Checks what the admin typed and returns a clean command definition (or an error message).
async function cleanCustom(body, existingId) {
  const fail = (error) => ({ error });
  const name = String(body.name || '').trim().toLowerCase().replace(/^[^a-z0-9]+/, '');
  if (!NAME_RE.test(name)) return fail('Command name must be 2 to 20 letters or numbers, starting with a letter (e.g. weather).');
  const aliases = String(Array.isArray(body.aliases) ? body.aliases.join(',') : body.aliases || '')
    .split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
  if (aliases.length > 5) return fail('Use at most 5 aliases.');
  const names = [name, ...aliases];
  if (new Set(names).size !== names.length) return fail('The name and aliases must all be different.');
  for (const n of names) {
    if (!NAME_RE.test(n)) return fail(`"${n}" is not a valid name (letters and numbers only, 2 to 20 characters).`);
    if (isBuiltinName(n)) return fail(`"${n}" is already a built-in command. Choose another name.`);
    const clash = db.features().custom.find((c) => c.id !== existingId && (c.name === n || (c.aliases || []).includes(n)));
    if (clash) return fail(`"${n}" is already used by the custom command "${clash.name}".`);
  }
  const type = body.type;
  if (!['text', 'image', 'api'].includes(type)) return fail('Choose a command type.');
  const category = CATEGORY_NAMES.includes(body.category) ? body.category : 'Custom';
  const description = String(body.description || '').trim().slice(0, 120);
  if (!description) return fail('Add a short description (shown in the menu and help).');
  const usage = String(body.usage || '').trim().slice(0, 60);
  const reply = String(body.reply || '').slice(0, 2000);
  const def = { name, aliases, category, type, description, usage: usage || name, needsArgs: body.needsArgs === true, reply, imageUrl: '', apiUrl: '' };

  if (type === 'text' && !reply.trim()) return fail('Write the reply message.');
  if (type === 'image') {
    def.imageUrl = String(body.imageUrl || '').trim().slice(0, 500);
    if (!def.imageUrl) return fail('Add the image link.');
    try { await safefetch.assertPublicUrl(def.imageUrl); } catch (e) { return fail('Image link: ' + e.message); }
    def.reply = reply.slice(0, 1000);
  }
  if (type === 'api') {
    def.apiUrl = String(body.apiUrl || '').trim().slice(0, 500);
    if (!def.apiUrl) return fail('Add the web address to fetch.');
    try { await safefetch.assertPublicUrl(def.apiUrl.replace(/\{args\}/g, 'test')); } catch (e) { return fail('Web address: ' + e.message); }
  }
  return { def };
}

app.get('/api/admin/features', adminAuth, (req, res) => {
  const f = db.features();
  res.json({
    categories: CATEGORY_NAMES,
    custom: f.custom,
    builtins: listBuiltins().map((b) => ({ ...b, disabled: f.disabled.includes(b.name) })),
  });
});

app.post('/api/admin/features/custom', adminAuth, async (req, res) => {
  if (db.features().custom.length >= CUSTOM_LIMIT) return res.status(400).json({ error: `You can create up to ${CUSTOM_LIMIT} custom commands.` });
  const r = await cleanCustom(req.body);
  if (r.error) return res.status(400).json({ error: r.error });
  const cmd = db.addCustom({ id: crypto.randomUUID(), ...r.def, enabled: req.body.enabled !== false, createdAt: new Date().toISOString(), createdBy: req.user.email });
  db.addAudit({ admin: req.user.email, action: 'add-command', target: cmd.name });
  res.json(cmd);
});

app.put('/api/admin/features/custom/:id', adminAuth, async (req, res) => {
  const existing = db.features().custom.find((c) => c.id === req.params.id);
  if (!existing) return res.status(404).json({ error: 'Command not found.' });
  const r = await cleanCustom(req.body, existing.id);
  if (r.error) return res.status(400).json({ error: r.error });
  const cmd = db.updateCustom(existing.id, { ...r.def, enabled: req.body.enabled !== false });
  db.addAudit({ admin: req.user.email, action: 'edit-command', target: cmd.name });
  res.json(cmd);
});

app.post('/api/admin/features/custom/:id/enabled', adminAuth, (req, res) => {
  const existing = db.features().custom.find((c) => c.id === req.params.id);
  if (!existing) return res.status(404).json({ error: 'Command not found.' });
  db.updateCustom(existing.id, { enabled: req.body.enabled === true });
  db.addAudit({ admin: req.user.email, action: req.body.enabled === true ? 'enable-command' : 'disable-command', target: existing.name });
  res.json({ ok: true });
});

app.delete('/api/admin/features/custom/:id', adminAuth, (req, res) => {
  const existing = db.features().custom.find((c) => c.id === req.params.id);
  if (!existing) return res.status(404).json({ error: 'Command not found.' });
  db.removeCustom(existing.id);
  db.addAudit({ admin: req.user.email, action: 'delete-command', target: existing.name });
  res.json({ ok: true });
});

// switch a built-in command (or toggle feature) off or on for everyone
app.post('/api/admin/features/builtin', adminAuth, (req, res) => {
  const name = String(req.body.name || '');
  const target = listBuiltins().find((b) => b.name === name);
  if (!target) return res.status(404).json({ error: 'Unknown command.' });
  if (PROTECTED_COMMANDS.has(name)) return res.status(400).json({ error: 'This command must always stay on.' });
  db.setBuiltinDisabled(name, req.body.disabled === true);
  db.addAudit({ admin: req.user.email, action: req.body.disabled === true ? 'turn-off-builtin' : 'turn-on-builtin', target: name });
  res.json({ ok: true });
});

// try a command without saving it
app.post('/api/admin/features/preview', adminAuth, async (req, res) => {
  const type = req.body.type;
  if (!['text', 'image', 'api'].includes(type)) return res.status(400).json({ error: 'Choose a command type.' });
  const def = {
    type,
    reply: String(req.body.reply || '').slice(0, 2000),
    imageUrl: String(req.body.imageUrl || '').trim(),
    apiUrl: String(req.body.apiUrl || '').trim(),
  };
  try {
    if (type === 'image') await safefetch.assertPublicUrl(def.imageUrl);
    const out = await previewCustom(def, String(req.body.args || '').slice(0, 200));
    res.json(out);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// remove sign-ups that never verified their email
setInterval(() => {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  for (const u of [...db.all()]) {
    if (!u.verified && new Date(u.createdAt).getTime() < cutoff) db.remove(u.id);
  }
}, 3600 * 1000);

app.listen(PORT, () => {
  console.log(`${cfg.NAME} listening on ${PORT}`);
  if (!mailer.configured) console.log('NOTE: SMTP is not configured. Verification codes will be printed here instead of emailed.');
  mgr.resumeAll();
});
