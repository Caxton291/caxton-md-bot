// Features + command system for one user's WhatsApp connection.
// Commands are typed by the account owner in any chat (usually "Message yourself").
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const safefetch = require('./safefetch');
const {
  downloadMediaMessage,
  normalizeMessageContent,
  jidNormalizedUser,
} = require('@whiskeysockets/baileys');

let logoBuf;
function getLogo() {
  if (logoBuf === undefined) {
    try { logoBuf = fs.readFileSync(path.join(__dirname, 'public', 'logo-wa.jpg')); } catch { logoBuf = null; }
  }
  return logoBuf;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function fmtDur(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`, `${s % 60}s`].filter(Boolean).join(' ');
}
function parseDuration(str = '') {
  const m = /^(\d+)(s|m|h|d)$/i.exec(str);
  if (!m) return null;
  return Number(m[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2].toLowerCase()];
}

// ---------- message helpers ----------
const SKIP_KEYS = ['messageContextInfo', 'senderKeyDistributionMessage'];
const contentType = (content) => Object.keys(content || {}).find((k) => !SKIP_KEYS.includes(k));
const unwrap = (message) => normalizeMessageContent(message) || {};
function textOf(content) {
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    ''
  );
}
const ctxInfo = (content) => content[contentType(content)]?.contextInfo;
const MEDIA_TYPES = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'];
const mediaTypeOf = (message) => {
  const c = unwrap(message);
  return MEDIA_TYPES.find((t) => c[t]);
};

function getQuoted(msg, jid) {
  const ci = ctxInfo(unwrap(msg.message));
  if (!ci?.quotedMessage) return null;
  return {
    key: { remoteJid: ci.remoteJid || jid, id: ci.stanzaId, participant: ci.participant, fromMe: false },
    message: ci.quotedMessage,
    sender: ci.participant,
  };
}
const getMentions = (msg) => ctxInfo(unwrap(msg.message))?.mentionedJid || [];

async function copyToSelf(sock, self, m, label, mentions = []) {
  const content = unwrap(m.message);
  const t = contentType(content);
  if (MEDIA_TYPES.includes(t)) {
    const buffer = await downloadMediaMessage(m, 'buffer', {});
    const kind = t.replace('Message', '');
    const cap = content[t].caption;
    if (kind === 'document') {
      await sock.sendMessage(self, {
        document: buffer,
        mimetype: content[t].mimetype,
        fileName: content[t].fileName || 'file',
        caption: label,
        mentions,
      });
    } else if (kind === 'audio') {
      await sock.sendMessage(self, { text: label, mentions });
      await sock.sendMessage(self, { audio: buffer, mimetype: content[t].mimetype || 'audio/mpeg', ptt: !!content[t].ptt });
    } else {
      await sock.sendMessage(self, { [kind]: buffer, caption: cap ? `${label}\n${cap}` : label, mentions });
    }
    return true;
  }
  if (t === 'conversation' || t === 'extendedTextMessage') {
    const text = content.conversation || content.extendedTextMessage?.text;
    await sock.sendMessage(self, { text: `${label}\n\n${text}`, mentions });
    return true;
  }
  return false;
}

// ---------- command registry ----------
const CATS = [
  ['General', '📋'], ['Status', '📡'], ['Presence', '🟢'], ['Chat', '💬'],
  ['Media', '🖼️'], ['Group', '👥'], ['Tools', '🧰'], ['Fun', '🎲'], ['Custom', '✨'], ['Settings', '⚙️'],
];
const COMMANDS = [];
const add = (def) => COMMANDS.push(def);

const TOGGLES = [
  { key: 'autoview',      name: 'autoviewstatus', cat: 'Status',   label: 'Auto-view statuses' },
  { key: 'autolike',      name: 'autolikestatus', cat: 'Status',   label: 'Auto-like statuses' },
  { key: 'savestatus',    name: 'savestatus',     cat: 'Status',   label: 'Save statuses to your DM' },
  { key: 'alwaysonline',  name: 'alwaysonline',   cat: 'Presence', label: 'Always online' },
  { key: 'autoread',      name: 'autoread',       cat: 'Presence', label: 'Auto-read messages (blue ticks)' },
  { key: 'autotyping',    name: 'autotyping',     cat: 'Presence', label: 'Show "typing…" when you get a message' },
  { key: 'autorecording', name: 'autorecording',  cat: 'Presence', label: 'Show "recording…" when you get a message' },
  { key: 'antidelete',    name: 'antidelete',     cat: 'Chat',     label: 'Anti-delete (recover deleted messages)' },
];

for (const t of TOGGLES) {
  add({
    cat: t.cat,
    usage: `${t.name}on / ${t.name}off`,
    names: [t.name, `${t.name}on`, `${t.name}off`],
    desc: `Turn "${t.label}" on or off`,
    async run(c) {
      let value;
      if (c.cmd === t.name) {
        const a = (c.args[0] || '').toLowerCase();
        if (a !== 'on' && a !== 'off') return c.reply(`Use *${c.prefix}${t.name}on* or *${c.prefix}${t.name}off*`);
        value = a === 'on';
      } else value = !c.cmd.endsWith('off');
      c.set(t.key, value);
      if (t.key === 'alwaysonline') await c.sock.sendPresenceUpdate(value ? 'available' : 'unavailable').catch(() => {});
      return c.reply(`${value ? '✅' : '❌'} *${t.label}* is now *${value ? 'ON' : 'OFF'}*`);
    },
  });
}

// --- General ---
add({ cat: 'General', usage: 'menu', names: ['menu', 'commands', 'list'], desc: 'Show all commands',
  run: (c) => sendMenu(c) });

add({ cat: 'General', usage: 'contact', names: ['contact', 'support', 'owner'], desc: 'Contact details for Caxton Technologies support',
  run: (c) => c.reply(
    `📞 *${cfg.COMPANY} support*\n\nCall / WhatsApp: ${cfg.PHONE_DISPLAY}\nChat: https://wa.me/${cfg.PHONE_INTL}\nEmail: ${cfg.EMAIL}`
  ) });

add({ cat: 'General', usage: 'help <command>', names: ['help'], desc: 'Explain one command, e.g. help remind',
  run: (c) => {
    const q = (c.args[0] || '').toLowerCase().replace(c.prefix, '');
    if (!q) return sendMenu(c);
    const def = INDEX.get(q);
    const cu = !def && findCustom(q, c.features);
    if (cu) return c.reply(`*${fmtUsage(c.prefix, cu.usage || cu.name)}*\n${cu.description}`);
    if (!def) return c.reply(`I don't know "${q}". Send *${c.prefix}menu* to see all commands.`);
    return c.reply(`*${fmtUsage(c.prefix, def.usage)}*\n${def.desc}`);
  } });

add({ cat: 'General', usage: 'ping', names: ['ping'], desc: 'Check that the bot is alive and how fast it is',
  async run(c) {
    const t0 = Date.now();
    const sent = await c.reply('🏓 Pinging…');
    const ms = Date.now() - t0;
    await c.sock.sendMessage(c.jid, { text: `🏓 Pong! *${ms} ms*`, edit: sent.key }).catch(() => {});
  } });

add({ cat: 'General', usage: 'alive', names: ['alive', 'stats', 'uptime'], desc: 'Uptime, memory and feature status',
  run: (c) => {
    const on = TOGGLES.filter((t) => c.s[t.key]).length;
    return c.reply(
      `✅ *Bot is running*\n⏱ Uptime: ${fmtDur(Date.now() - c.startedAt)}\n` +
      `⚙️ Features on: ${on}/${TOGGLES.length}\n🗂 Cached messages: ${c.store.size}\n` +
      `💾 Server memory: ${Math.round(process.memoryUsage().rss / 1048576)} MB`
    );
  } });

// --- Status ---
add({ cat: 'Status', usage: 'save', names: ['save'], desc: 'Reply to a status, photo, video or text to copy it to your own chat',
  async run(c) {
    if (!c.quoted) return c.reply(`Reply to a status or media with *${c.prefix}save*`);
    const who = c.quoted.sender || c.quoted.key.participant;
    const label = `💾 Saved${who ? ` from @${who.split('@')[0]}` : ''}`;
    const ok = await copyToSelf(c.sock, c.self, c.quoted, label, who ? [who] : []);
    return c.react(ok ? '✅' : '❌');
  } });

// --- Presence ---
add({ cat: 'Presence', usage: 'afk <reason>', names: ['afk'], desc: 'Auto-reply to private chats while you are away',
  run: (c) => {
    c.set('afk', { on: true, reason: c.arg || 'Away right now', since: Date.now() });
    return c.reply(`🌙 AFK mode *ON*: ${c.arg || 'Away right now'}\nSend *${c.prefix}back* when you return.`);
  } });
add({ cat: 'Presence', usage: 'back', names: ['back', 'afkoff'], desc: 'Turn AFK mode off',
  run: (c) => { c.set('afk', { on: false, reason: '', since: 0 }); return c.reply('👋 Welcome back! AFK mode is *OFF*.'); } });

// --- Chat ---
add({ cat: 'Chat', usage: 'del', names: ['del', 'delete'], desc: 'Reply to a message to delete it for everyone (yours, or anyone’s if you are a group admin)',
  async run(c) {
    if (!c.quoted) return c.reply(`Reply to the message you want deleted with *${c.prefix}del*`);
    const mine = !c.quoted.sender || jidNormalizedUser(c.quoted.sender) === c.self;
    await c.sock.sendMessage(c.jid, {
      delete: { remoteJid: c.jid, id: c.quoted.key.id, fromMe: mine, participant: mine ? undefined : c.quoted.sender },
    });
    await c.sock.sendMessage(c.jid, { delete: c.msg.key }).catch(() => {});
  } });

add({ cat: 'Chat', usage: 'remind <10m|2h|1d> <text>', names: ['remind', 'reminder'], desc: 'Get a reminder in your own chat after a delay (up to 24 days)',
  run: (c) => {
    const ms = parseDuration(c.args[0]);
    const text = c.args.slice(1).join(' ');
    if (!ms || !text) return c.reply(`Usage: *${c.prefix}remind 30m call mum*  (s, m, h or d)`);
    if (ms > 24 * 864e5) return c.reply('Maximum is 24 days.');
    const list = [...(c.s.reminders || []), { id: crypto.randomUUID(), due: Date.now() + ms, text }];
    c.set('reminders', list);
    return c.reply(`⏰ Got it. I'll remind you in *${fmtDur(ms)}*.`);
  } });
add({ cat: 'Chat', usage: 'reminders', names: ['reminders'], desc: 'List your pending reminders',
  run: (c) => {
    const list = c.s.reminders || [];
    if (!list.length) return c.reply('No pending reminders.');
    return c.reply('⏰ *Pending reminders*\n' + list.map((r, i) => `${i + 1}. ${r.text} (in ${fmtDur(r.due - Date.now())})`).join('\n'));
  } });

// --- Media ---
add({ cat: 'Media', usage: 'sticker', names: ['sticker', 's'], desc: 'Turn an image or short video into a sticker (reply to it, or send it with this as caption)',
  async run(c) {
    let lib;
    try { lib = require('wa-sticker-formatter'); }
    catch { return c.reply('Sticker maker is not installed on the server. Run: npm install wa-sticker-formatter'); }
    const own = mediaTypeOf(c.msg.message) ? { key: c.msg.key, message: c.msg.message } : null;
    const target = c.quoted && mediaTypeOf(c.quoted.message) ? c.quoted : own;
    if (!target || !['imageMessage', 'videoMessage'].includes(mediaTypeOf(target.message))) {
      return c.reply(`Reply to an image or short video with *${c.prefix}sticker*`);
    }
    const buffer = await downloadMediaMessage(target, 'buffer', {});
    const st = new lib.Sticker(buffer, { pack: cfg.NAME, author: '', type: lib.StickerTypes.FULL, quality: 60 });
    await c.sock.sendMessage(c.jid, await st.toMessage(), { quoted: c.msg });
  } });

add({ cat: 'Media', usage: 'pp [@user]', names: ['pp', 'dp'], desc: 'Get someone’s profile picture (mention them, reply to them, or use in a chat)',
  async run(c) {
    const target = c.mentions[0] || c.quoted?.sender || (c.isGroup ? c.jid : c.jid === c.self ? c.self : c.jid);
    try {
      const url = await c.sock.profilePictureUrl(target, 'image');
      await c.sock.sendMessage(c.jid, { image: { url }, caption: '🖼️ Profile picture' }, { quoted: c.msg });
    } catch { await c.reply('No profile picture found, or it is hidden.'); }
  } });

// --- Group ---
async function groupOnly(c) {
  if (!c.isGroup) { await c.reply('This command only works inside a group.'); return null; }
  return c.sock.groupMetadata(c.jid);
}
add({ cat: 'Group', usage: 'tagall [message]', names: ['tagall'], desc: 'Mention every member of the group',
  async run(c) {
    const meta = await groupOnly(c); if (!meta) return;
    const ids = meta.participants.map((p) => p.id);
    const text = `📣 *${c.arg || 'Attention everyone'}*\n\n` + ids.map((i) => `@${i.split('@')[0]}`).join('\n');
    await c.sock.sendMessage(c.jid, { text, mentions: ids });
  } });
add({ cat: 'Group', usage: 'hidetag <message>', names: ['hidetag'], desc: 'Send a message that silently notifies everyone',
  async run(c) {
    const meta = await groupOnly(c); if (!meta) return;
    if (!c.arg) return c.reply(`Usage: *${c.prefix}hidetag your message*`);
    await c.sock.sendMessage(c.jid, { text: c.arg, mentions: meta.participants.map((p) => p.id) });
  } });
add({ cat: 'Group', usage: 'groupinfo', names: ['groupinfo', 'ginfo'], desc: 'Show details about the current group',
  async run(c) {
    const meta = await groupOnly(c); if (!meta) return;
    const admins = meta.participants.filter((p) => p.admin).length;
    return c.reply(
      `👥 *${meta.subject}*\nMembers: ${meta.participants.length}\nAdmins: ${admins}\n` +
      `Created: ${new Date((meta.creation || 0) * 1000).toDateString()}\n` + (meta.desc ? `\n${meta.desc}` : '')
    );
  } });

// --- Tools ---
add({ cat: 'Tools', usage: 'calc <expression>', names: ['calc', 'math'], desc: 'Calculator, e.g. calc (12+8)*3/4',
  run: (c) => {
    const expr = c.arg.replace(/\^/g, '**').replace(/,/g, '');
    if (!expr || !/^[0-9+\-*/().%\s]+$/.test(expr)) return c.reply(`Usage: *${c.prefix}calc 12*(3+4)*  (numbers and + - * / % ^ ( ) only)`);
    let out;
    try { out = Function(`"use strict"; return (${expr})`)(); } catch { return c.reply('That expression is not valid.'); }
    if (typeof out !== 'number' || !Number.isFinite(out)) return c.reply('That expression is not valid.');
    return c.reply(`🧮 ${c.arg} = *${Math.round(out * 1e10) / 1e10}*`);
  } });
add({ cat: 'Tools', usage: 'time [Region/City]', names: ['time', 'date'], desc: 'Current date and time, e.g. time Africa/Nairobi',
  run: (c) => {
    const tz = c.args[0] || c.s.timezone || 'UTC';
    try {
      const str = new Date().toLocaleString('en-GB', { timeZone: tz, dateStyle: 'full', timeStyle: 'medium' });
      return c.reply(`🕒 *${tz}*\n${str}`);
    } catch { return c.reply('Unknown timezone. Try something like Africa/Nairobi or Europe/London.'); }
  } });
add({ cat: 'Tools', usage: 'password [length]', names: ['password', 'pass'], desc: 'Generate a strong password (sent to your own chat only)',
  run: async (c) => {
    const len = Math.min(64, Math.max(8, parseInt(c.args[0], 10) || 16));
    const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*?';
    let pw = '';
    for (let i = 0; i < len; i++) pw += chars[crypto.randomInt(chars.length)];
    await c.sock.sendMessage(c.self, { text: `🔐 Your new password:\n${pw}` });
    return c.react('🔐');
  } });

// --- Fun ---
const BALL = ['Yes, definitely.', 'It is certain.', 'Most likely.', 'Ask again later.', 'Cannot predict now.', 'Don’t count on it.', 'My sources say no.', 'Very doubtful.'];
const JOKES = [
  'Why do programmers prefer dark mode? Because light attracts bugs.',
  'I told my phone I needed space. Now it says "Storage almost full".',
  'Why did the scarecrow win an award? He was outstanding in his field.',
  'I would tell you a UDP joke, but you might not get it.',
  'Why don’t eggs tell jokes? They’d crack each other up.',
  'There are 10 kinds of people: those who understand binary and those who don’t.',
];
const FACTS = [
  'Honey never spoils. Edible honey has been found in ancient Egyptian tombs.',
  'Octopuses have three hearts and blue blood.',
  'Bananas are berries, but strawberries are not.',
  'A day on Venus is longer than its year.',
  'Kenya’s Lake Turkana is the world’s largest permanent desert lake.',
  'Sharks existed before trees did.',
];
const QUOTES = [
  '“The secret of getting ahead is getting started.” – Mark Twain',
  '“It always seems impossible until it’s done.” – Nelson Mandela',
  '“Well done is better than well said.” – Benjamin Franklin',
  '“Do what you can, with what you have, where you are.” – Theodore Roosevelt',
  '“Whether you think you can or think you can’t, you’re right.” – Henry Ford',
];
add({ cat: 'Fun', usage: 'flip', names: ['flip', 'coin'], desc: 'Flip a coin', run: (c) => c.reply(`🪙 ${pick(['Heads', 'Tails'])}!`) });
add({ cat: 'Fun', usage: 'dice [sides]', names: ['dice', 'roll'], desc: 'Roll a dice (default 6 sides)',
  run: (c) => c.reply(`🎲 You rolled *${rand(1, Math.min(1000, Math.max(2, parseInt(c.args[0], 10) || 6)))}*`) });
add({ cat: 'Fun', usage: '8ball <question>', names: ['8ball'], desc: 'Ask the magic 8-ball',
  run: (c) => c.reply(c.arg ? `🎱 ${pick(BALL)}` : `Ask a question: *${c.prefix}8ball will I win?*`) });
add({ cat: 'Fun', usage: 'choose a | b | c', names: ['choose', 'pickone'], desc: 'Pick one option at random',
  run: (c) => {
    const opts = c.arg.split(/[|,]/).map((x) => x.trim()).filter(Boolean);
    return c.reply(opts.length < 2 ? `Usage: *${c.prefix}choose pizza | burger | rice*` : `🤔 I choose: *${pick(opts)}*`);
  } });
add({ cat: 'Fun', usage: 'joke', names: ['joke'], desc: 'A random joke', run: (c) => c.reply(`😂 ${pick(JOKES)}`) });
add({ cat: 'Fun', usage: 'fact', names: ['fact'], desc: 'A random fact', run: (c) => c.reply(`💡 ${pick(FACTS)}`) });
add({ cat: 'Fun', usage: 'quote', names: ['quote'], desc: 'A motivational quote', run: (c) => c.reply(`✨ ${pick(QUOTES)}`) });

// --- Settings ---
add({ cat: 'Settings', usage: 'settings', names: ['settings', 'status'], desc: 'Show every setting and whether it is on',
  run: (c) => {
    const rows = TOGGLES.map((t) => `${c.s[t.key] ? '✅' : '❌'} ${t.label}`);
    rows.push(`🌙 AFK: ${c.s.afk?.on ? `ON (${c.s.afk.reason})` : 'off'}`);
    rows.push(`❤️ Like emoji: ${c.s.likeEmoji}`, `🔣 Prefix: ${c.prefix}`, `🕒 Timezone: ${c.s.timezone || 'UTC'}`);
    return c.reply(`⚙️ *Settings*\n\n${rows.join('\n')}`);
  } });
add({ cat: 'Settings', usage: 'setprefix <symbol>', names: ['setprefix'], desc: 'Change the command prefix (1-2 symbols, e.g. ! or #)',
  run: (c) => {
    if (!/^[^\sA-Za-z0-9]{1,2}$/.test(c.arg)) return c.reply('Use 1 or 2 symbols, e.g. *.setprefix !*');
    c.set('prefix', c.arg);
    return c.reply(`✅ Prefix is now *${c.arg}*  (try ${c.arg}menu)`);
  } });
add({ cat: 'Settings', usage: 'setemoji <emoji>', names: ['setemoji', 'likeemoji'], desc: 'Emoji used when auto-liking statuses',
  run: (c) => {
    if (!c.arg || c.arg.length > 8) return c.reply(`Usage: *${c.prefix}setemoji 🔥*`);
    c.set('likeEmoji', c.arg);
    return c.reply(`✅ Like emoji set to ${c.arg}`);
  } });
add({ cat: 'Settings', usage: 'settimezone <Region/City>', names: ['settimezone', 'settz'], desc: 'Default timezone for the time command',
  run: (c) => {
    try { new Intl.DateTimeFormat('en', { timeZone: c.arg }); } catch { return c.reply('Unknown timezone. Example: *Africa/Nairobi*'); }
    c.set('timezone', c.arg);
    return c.reply(`✅ Timezone set to ${c.arg}`);
  } });

// ---------- admin-made (custom) commands ----------
const PROTECTED = new Set(['menu', 'help', 'contact']); // can never be switched off
const CATEGORY_NAMES = CATS.map((c) => c[0]);

function getPath(obj, p) {
  return p.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
    .reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// Fills in {args} {prefix} {date} {time} {me} {text} {pick:a|b|c} {json.field.path}
function render(tpl, vars, json) {
  return String(tpl || '').replace(/\{([^{}]+)\}/g, (m, key) => {
    if (key.startsWith('pick:')) return pick(key.slice(5).split('|'));
    if (key.startsWith('json.') || key.startsWith('json[')) {
      const v = getPath(json, key.slice(4));
      return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    return key in vars ? String(vars[key]) : m;
  });
}

async function buildCustom(def, vars) {
  let json;
  if (def.type === 'api') {
    const url = String(def.apiUrl).replace(/\{args\}/g, encodeURIComponent(vars.args || ''));
    const raw = await safefetch.fetchText(url);
    try { json = JSON.parse(raw); } catch { json = undefined; }
    vars = { ...vars, text: raw.trim().slice(0, 1500) };
  }
  let text = render(def.reply || (def.type === 'api' ? '{text}' : ''), vars, json).trim().slice(0, 3000);
  if (!text && def.type !== 'image') text = '(no result)';
  return { text, imageUrl: def.type === 'image' ? def.imageUrl : null };
}

function customVars(arg, prefix, selfJid, tz) {
  const zone = tz || 'UTC';
  const now = new Date();
  let date, time;
  try {
    date = now.toLocaleDateString('en-GB', { timeZone: zone, dateStyle: 'full' });
    time = now.toLocaleTimeString('en-GB', { timeZone: zone });
  } catch { date = now.toDateString(); time = now.toLocaleTimeString('en-GB'); }
  return { args: arg, prefix, me: String(selfJid || '').split('@')[0].split(':')[0], date, time };
}

async function runCustom(c, def) {
  if (def.needsArgs && !c.arg) return c.reply(`Usage: *${c.prefix}${def.usage || def.name}*`);
  const out = await buildCustom(def, customVars(c.arg, c.prefix, c.self, c.s.timezone));
  if (out.imageUrl) {
    return c.sock.sendMessage(c.jid, { image: { url: out.imageUrl }, caption: out.text || undefined }, { quoted: c.msg });
  }
  return c.reply(out.text);
}

// Used by the admin console to test a command before saving it
async function previewCustom(def, args = '') {
  return buildCustom(def, customVars(args, '.', '254700000000@s.whatsapp.net', 'UTC'));
}

const findCustom = (name, feats) =>
  (feats.custom || []).find((d) => d.enabled && (d.name === name || (d.aliases || []).includes(name)));

// If the admin switched off a toggle feature (e.g. autolikestatus), it stops working for everyone.
function killSwitch(s, feats) {
  const off = new Set(feats.disabled || []);
  const out = { ...s };
  for (const t of TOGGLES) if (off.has(t.name)) out[t.key] = false;
  return out;
}

// ---------- index + menu ----------
const INDEX = new Map();
for (const def of COMMANDS) {
  if (!def.names) def.names = [def.usage.split(' ')[0]];
  for (const n of def.names) INDEX.set(n, def);
}
const fmtUsage = (prefix, usage) => usage.split(' / ').map((u) => prefix + u).join(' / ');
const isBuiltinName = (n) => INDEX.has(n);

function visibleEntries(feats) {
  const off = new Set(feats.disabled || []);
  return {
    builtins: COMMANDS.filter((d) => !off.has(d.names[0]) || PROTECTED.has(d.names[0])),
    customs: (feats.custom || []).filter((d) => d.enabled),
  };
}

function buildMenu(c) {
  const { builtins, customs } = visibleEntries(c.features);
  const header = [
    `╭━━〔 🤖 *${cfg.NAME.toUpperCase()}* 〕━━┈`,
    `┃ ⏱ Uptime: ${fmtDur(Date.now() - c.startedAt)}`,
    `┃ 🔣 Prefix: ${c.prefix}`,
    `┃ 📦 Commands: ${builtins.length + customs.length}`,
    `┃ 📞 ${cfg.PHONE_DISPLAY}`,
    `┃ ✉️ ${cfg.EMAIL}`,
    '╰━━━━━━━━━━━━━━━━━┈',
  ].join('\n');
  const out = [];
  for (const [cat, icon] of CATS) {
    const list = builtins.filter((d) => d.cat === cat);
    const extra = customs.filter((d) => d.category === cat);
    if (!list.length && !extra.length) continue;
    out.push(`╭─〔 ${icon} *${cat}* 〕`);
    for (const d of list) out.push(`│ ${fmtUsage(c.prefix, d.usage)}`);
    for (const d of extra) out.push(`│ ${fmtUsage(c.prefix, d.usage || d.name)}`);
    out.push('╰─────────────┈', '');
  }
  out.push(`_Type ${c.prefix}help <command> for details_`, `_Powered by ${cfg.COMPANY}_`);
  return { header, body: out.join('\n') };
}

// Logo + header as a picture, then the command list as text.
async function sendMenu(c) {
  const { header, body } = buildMenu(c);
  const logo = getLogo();
  if (logo) {
    await c.sock.sendMessage(c.jid, { image: logo, caption: header }, { quoted: c.msg });
    return c.reply(body);
  }
  return c.reply(`${header}\n\n${body}`);
}

function listCommands(prefix = '.', feats = { custom: [], disabled: [] }) {
  const { builtins, customs } = visibleEntries(feats);
  return CATS.map(([cat, icon]) => ({
    category: cat,
    icon,
    commands: [
      ...builtins.filter((d) => d.cat === cat).map((d) => ({ usage: fmtUsage(prefix, d.usage), desc: d.desc })),
      ...customs.filter((d) => d.category === cat).map((d) => ({ usage: fmtUsage(prefix, d.usage || d.name), desc: d.description, custom: true })),
    ],
  })).filter((g) => g.commands.length);
}

// For the admin console: every built-in command with its primary name
function listBuiltins() {
  return COMMANDS.map((d) => ({ name: d.names[0], usage: d.usage, desc: d.desc, category: d.cat, protected: PROTECTED.has(d.names[0]) }));
}

// ---------- the bot ----------
function attachBot(sock, { get, set, features = () => ({ custom: [], disabled: [] }) }) {
  const startedAt = Date.now();
  const store = new Map(); // message cache for antidelete (memory only)
  const MAX = 2000;
  const lastPresence = new Map();
  const lastAfk = new Map();
  const remember = (m) => {
    if (!m.key?.id || !m.message) return;
    store.set(m.key.id, m);
    if (store.size > MAX) store.delete(store.keys().next().value);
  };

  // Always online + reminder checker
  const onlineTimer = setInterval(() => {
    if (get().alwaysonline && sock.user) sock.sendPresenceUpdate('available').catch(() => {});
  }, 30_000);
  const reminderTimer = setInterval(async () => {
    if (!sock.user) return;
    const list = get().reminders || [];
    const now = Date.now();
    const due = list.filter((r) => r.due <= now);
    if (!due.length) return;
    set('reminders', list.filter((r) => r.due > now));
    for (const r of due) {
      await sock.sendMessage(jidNormalizedUser(sock.user.id), { text: `⏰ *Reminder*\n${r.text}` }).catch(() => {});
    }
  }, 15_000);
  sock.ev.on('connection.update', ({ connection }) => {
    if (connection === 'close') { clearInterval(onlineTimer); clearInterval(reminderTimer); }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try { await handle(msg); } catch (e) { console.error('bot error:', e.message); }
    }
  });

  async function handle(msg) {
    if (!msg.message || !sock.user) return;
    const feats = features();
    const s = killSwitch(get(), feats);
    const prefix = s.prefix || '.';
    const self = jidNormalizedUser(sock.user.id);
    const jid = msg.key.remoteJid;

    // ----- Statuses -----
    if (jid === 'status@broadcast') {
      if (msg.key.fromMe) return;
      const poster = msg.key.participant;
      if (!poster) return;
      if (s.autoview) await sock.readMessages([msg.key]);
      if (s.autolike) {
        await sleep(rand(800, 2500)); // small human-like delay
        await sock.sendMessage('status@broadcast',
          { react: { text: s.likeEmoji || '❤️', key: msg.key } },
          { statusJidList: [poster, self] });
      }
      if (s.savestatus) {
        await copyToSelf(sock, self, msg, `📥 Status from @${poster.split('@')[0]}`, [poster]);
      }
      return;
    }

    // ----- Antidelete -----
    const proto = msg.message.protocolMessage;
    if (proto && proto.type === 0) {
      if (!s.antidelete) return;
      const orig = store.get(proto.key.id);
      if (!orig || orig.key.fromMe) return;
      const sender = orig.key.participant || orig.key.remoteJid;
      const where = orig.key.remoteJid.endsWith('@g.us') ? 'a group' : 'a private chat';
      await sock.sendMessage(self, { text: `🗑️ Deleted message from @${sender.split('@')[0]} in ${where}:`, mentions: [sender] });
      await sock.sendMessage(self, { forward: orig });
      return;
    }

    remember(msg);
    const content = unwrap(msg.message);
    const ctype = contentType(content);
    if (!ctype || ['protocolMessage', 'reactionMessage'].includes(ctype)) return;

    // ----- Automations on incoming messages -----
    if (!msg.key.fromMe) {
      const isPrivate = jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
      if (s.autoread) await sock.readMessages([msg.key]).catch(() => {});

      const pres = s.autotyping ? 'composing' : s.autorecording ? 'recording' : null;
      if (pres && Date.now() - (lastPresence.get(jid) || 0) > 15_000) {
        lastPresence.set(jid, Date.now());
        sock.sendPresenceUpdate(pres, jid).catch(() => {});
        setTimeout(() => sock.sendPresenceUpdate('paused', jid).catch(() => {}), rand(2000, 4000));
      }

      if (s.afk?.on && isPrivate && Date.now() - (lastAfk.get(jid) || 0) > 30 * 60_000) {
        lastAfk.set(jid, Date.now());
        await sock.sendMessage(jid, {
          text: `🌙 *Away message*\nThe owner is away: ${s.afk.reason}\n(since ${fmtDur(Date.now() - s.afk.since)} ago). They'll reply when they're back.`,
        }, { quoted: msg });
      }
      return;
    }

    // ----- Commands (owner only) -----
    if (ctxInfo(content)?.isForwarded) return; // e.g. antidelete copies must never run as commands
    const text = textOf(content);
    if (!text.startsWith(prefix)) return;
    const body = text.slice(prefix.length).trim();
    if (!body) return;
    const first = body.split(/\s+/)[0];
    const cmd = first.toLowerCase();
    const def = INDEX.get(cmd);
    const custom = def ? null : findCustom(cmd, feats);
    if (!def && !custom) {
      if (/^[a-z0-9]{2,}$/.test(cmd)) await sock.sendMessage(jid, { text: `❓ Unknown command. Send *${prefix}menu* to see what I can do.` }, { quoted: msg });
      return;
    }
    const arg = body.slice(first.length).trim();
    const c = {
      sock, msg, jid, self, prefix, cmd, arg, args: arg ? arg.split(/\s+/) : [],
      s, set, get, store, startedAt, features: feats,
      isGroup: jid.endsWith('@g.us'),
      quoted: getQuoted(msg, jid),
      mentions: getMentions(msg),
      reply: (t, extra = {}) => sock.sendMessage(jid, { text: t, ...extra }, { quoted: msg }),
      react: (emoji) => sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }),
    };
    if (def && (feats.disabled || []).includes(def.names[0]) && !PROTECTED.has(def.names[0])) {
      return c.reply('⛔ This command has been turned off by the administrator.');
    }
    try {
      await (def ? def.run(c) : runCustom(c, custom));
    } catch (e) {
      console.error(`command ${cmd} failed:`, e.message);
      await c.reply(`⚠️ That command failed: ${e.message}`).catch(() => {});
    }
  }
}

module.exports = { attachBot, listCommands, listBuiltins, previewCustom, isBuiltinName, CATEGORY_NAMES, PROTECTED_COMMANDS: PROTECTED, getLogo, TOGGLES };
