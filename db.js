// Tiny JSON-file database. Fine for a few hundred users; swap for Postgres/SQLite later.
//
// user:   { id, email, emailKey, hash, verified, otp, consentAt, createdAt, numbers: [number] }
// number: { id, phone, linked, welcomed, settings, createdAt }   (one WhatsApp number = one bot)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA = path.join(__dirname, 'data');
const FILE = path.join(DATA, 'db.json');
const SESSIONS = path.join(DATA, 'sessions');
fs.mkdirSync(DATA, { recursive: true });

// Canonical form of an email so aliases can't create extra accounts
// (a.b+tag@gmail.com == ab@gmail.com, googlemail.com == gmail.com).
function emailKey(email) {
  let [local, domain] = String(email).trim().toLowerCase().split('@');
  if (domain === 'googlemail.com') domain = 'gmail.com';
  local = local.split('+')[0];
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

const DEFAULTS = {
  autoview: true,
  autolike: true,
  alwaysonline: true,
  antidelete: true,
  savestatus: true,
  autoread: false,
  autotyping: false,
  autorecording: false,
  likeEmoji: '❤️',
  prefix: '.',
  timezone: 'UTC',
};

let data = { users: [], banned: { emails: [], phones: [] }, audit: [], features: { custom: [], disabled: [] } };
if (fs.existsSync(FILE)) {
  const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  data = {
    users: [], audit: [], ...parsed,
    banned: { emails: [], phones: [], ...(parsed.banned || {}) },
    features: { custom: [], disabled: [], ...(parsed.features || {}) },
  };
}

const save = () => {
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(data, null, 2));
  fs.renameSync(FILE + '.tmp', FILE);
};

// ---- migrate older single-number accounts ----
let migrated = false;
for (const u of data.users) {
  if (!u.numbers) {
    u.numbers = [];
    if (u.linked) {
      const id = crypto.randomUUID();
      const oldDir = path.join(SESSIONS, u.id);
      if (fs.existsSync(oldDir)) fs.renameSync(oldDir, path.join(SESSIONS, id));
      u.numbers.push({ id, phone: null, linked: true, welcomed: true, settings: u.settings || {}, createdAt: u.createdAt });
    }
    delete u.settings;
    delete u.linked;
    migrated = true;
  }
  if (u.verified === undefined) { u.verified = true; migrated = true; } // existing test accounts
  if (!u.emailKey) { u.emailKey = emailKey(u.email); migrated = true; }
}
if (migrated) save();

module.exports = {
  DEFAULTS,
  emailKey,
  all: () => data.users,

  // users
  findById: (id) => data.users.find((u) => u.id === id),
  findByEmailKey: (key) => data.users.find((u) => u.emailKey === key),
  create(user) { data.users.push(user); save(); return user; },
  update(id, patch) {
    const u = data.users.find((x) => x.id === id);
    if (!u) return null;
    Object.assign(u, patch);
    save();
    return u;
  },
  remove(id) { data.users = data.users.filter((u) => u.id !== id); save(); },

  // blocklist (abusers can't sign up again or link the same numbers)
  isEmailBanned: (key) => data.banned.emails.includes(key),
  isPhoneBanned: (phone) => data.banned.phones.includes(phone),
  banned: () => data.banned,
  ban(type, value) {
    if (!data.banned[type].includes(value)) { data.banned[type].push(value); save(); }
  },
  unban(type, value) {
    data.banned[type] = data.banned[type].filter((x) => x !== value);
    save();
  },

  // bot features managed from the admin console
  // custom:   admin-made commands  { id, name, aliases[], category, type, description, usage, needsArgs, reply, imageUrl, apiUrl, enabled }
  // disabled: names of built-in commands switched off for everyone
  features: () => data.features,
  addCustom(cmd) { data.features.custom.push(cmd); save(); return cmd; },
  updateCustom(id, patch) {
    const c = data.features.custom.find((x) => x.id === id);
    if (!c) return null;
    Object.assign(c, patch);
    save();
    return c;
  },
  removeCustom(id) { data.features.custom = data.features.custom.filter((x) => x.id !== id); save(); },
  setBuiltinDisabled(name, disabled) {
    const list = data.features.disabled.filter((n) => n !== name);
    if (disabled) list.push(name);
    data.features.disabled = list;
    save();
  },

  // admin activity log (newest first, capped)
  addAudit(entry) {
    data.audit.unshift({ at: new Date().toISOString(), ...entry });
    if (data.audit.length > 300) data.audit.length = 300;
    save();
  },
  audit: () => data.audit,

  // numbers
  findNumber(numberId) {
    for (const user of data.users) {
      const number = user.numbers.find((n) => n.id === numberId);
      if (number) return { user, number };
    }
    return null;
  },
  phoneInUse: (phone) => data.users.some((u) => u.numbers.some((n) => n.phone === phone)),
  addNumber(userId, number) {
    const u = data.users.find((x) => x.id === userId);
    u.numbers.push(number);
    save();
    return number;
  },
  updateNumber(numberId, patch) {
    const f = this.findNumber(numberId);
    if (!f) return null;
    Object.assign(f.number, patch);
    save();
    return f.number;
  },
  removeNumber(numberId) {
    for (const u of data.users) u.numbers = u.numbers.filter((n) => n.id !== numberId);
    save();
  },
};
