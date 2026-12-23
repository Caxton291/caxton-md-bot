// Keeps one WhatsApp connection alive per linked number (an account can have several).
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const {
  default: makeWASocket,
  Browsers,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
} = require('@whiskeysockets/baileys');
const db = require('./db');
const cfg = require('./config');
const { attachBot, getLogo } = require('./bot');

const SESS_DIR = path.join(__dirname, 'data', 'sessions');
const MAX_SESSIONS = parseInt(process.env.MAX_SESSIONS || '50', 10);
const PAIR_TIMEOUT_MS = 3 * 60 * 1000;
const short = (id) => id.slice(0, 6);

// numberId -> { sock, status, code, phone, error, stopped, pairTimer }
const sessions = new Map();
const dirOf = (numberId) => path.join(SESS_DIR, numberId);

function getState(numberId) {
  const s = sessions.get(numberId);
  if (!s) return { status: 'idle', code: null, error: null };
  return { status: s.status, code: s.code, error: s.error || null };
}

async function welcome(sock, numberId) {
  const f = db.findNumber(numberId);
  if (!f || f.number.welcomed) return;
  db.updateNumber(numberId, { welcomed: true });
  const self = jidNormalizedUser(sock.user.id);
  const prefix = f.number.settings?.prefix || db.DEFAULTS.prefix;
  const caption =
    `✅ *${cfg.NAME} is connected!*\n\nSend *${prefix}menu* to see everything I can do.\n\n` +
    `📞 ${cfg.PHONE_DISPLAY}\n✉️ ${cfg.EMAIL}\n_Powered by ${cfg.COMPANY}_`;
  const logo = getLogo();
  try {
    if (logo) await sock.sendMessage(self, { image: logo, caption });
    else await sock.sendMessage(self, { text: caption });
  } catch (e) { console.error('welcome failed:', e.message); }
}

async function connect(numberId, phone) {
  let s = sessions.get(numberId);
  if (!s) {
    s = { sock: null, status: 'connecting', code: null, phone, error: null, stopped: false, pairTimer: null };
    sessions.set(numberId, s);
  }
  s.stopped = false;
  if (phone) s.phone = phone;

  const { state, saveCreds } = await useMultiFileAuthState(dirOf(numberId));
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    markOnlineOnConnect: true,
    syncFullHistory: false,
    browser: Browsers.ubuntu('Chrome'), // pairing codes need a recognized browser identity
  });
  s.sock = sock;

  sock.ev.on('creds.update', saveCreds);

  attachBot(sock, {
    features: () => db.features(),
    get: () => ({ ...db.DEFAULTS, ...(db.findNumber(numberId)?.number.settings || {}) }),
    set: (k, v) => {
      const f = db.findNumber(numberId);
      if (f) db.updateNumber(numberId, { settings: { ...f.number.settings, [k]: v } });
    },
  });

  let requested = false;
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    // A "qr" event means the socket is ready for pairing; we ask for a code instead.
    if (qr && !sock.authState.creds.registered && s.phone && !requested) {
      requested = true;
      try {
        s.code = await sock.requestPairingCode(s.phone);
        s.status = 'awaiting_code';
        console.log(`[${short(numberId)}] pairing code issued for ${s.phone}: ${s.code}`);
        clearTimeout(s.pairTimer);
        s.pairTimer = setTimeout(() => {
          if (s.status === 'awaiting_code') destroy(numberId, true, 'Code expired. Tap "Get new code" to try again.');
        }, PAIR_TIMEOUT_MS);
      } catch (e) {
        console.error(`[${short(numberId)}] pairing code request failed:`, e.message);
        s.status = 'error';
        s.error = 'Could not get a pairing code. Check the number and try again.';
      }
    }

    if (connection === 'open') {
      s.status = 'connected';
      s.code = null;
      s.error = null;
      clearTimeout(s.pairTimer);
      const realPhone = sock.user?.id?.split(':')[0]?.split('@')[0];
      db.updateNumber(numberId, { linked: true, ...(realPhone ? { phone: realPhone } : {}) });
      welcome(sock, numberId);
    }

    if (connection === 'close') {
      if (s.stopped) return;
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log(`[${short(numberId)}] connection closed, status code: ${code}, reason: ${lastDisconnect?.error?.message}`);
      if (code === DisconnectReason.loggedOut) {
        await destroy(numberId, true, 'This number was unlinked from the phone. Link it again to continue.');
        return;
      }
      // Normal after pairing (restart required) and on network blips: reconnect.
      setTimeout(() => {
        if (!s.stopped && sessions.get(numberId) === s) connect(numberId, s.phone).catch(() => {});
      }, 2000);
    }
  });
}

async function destroy(numberId, wipe, errorMsg = null) {
  const s = sessions.get(numberId);
  if (s) {
    s.stopped = true;
    clearTimeout(s.pairTimer);
    try { s.sock?.end(undefined); } catch {}
    sessions.delete(numberId);
  }
  if (wipe) {
    fs.rmSync(dirOf(numberId), { recursive: true, force: true });
    if (db.findNumber(numberId)) db.updateNumber(numberId, { linked: false });
  }
  if (errorMsg) {
    // Keep a message around for a while so the dashboard can explain what happened
    sessions.set(numberId, { status: 'error', code: null, error: errorMsg, stopped: true });
    setTimeout(() => {
      const cur = sessions.get(numberId);
      if (cur && cur.status === 'error' && cur.stopped) sessions.delete(numberId);
    }, 10 * 60_000);
  }
}

async function startLink(numberId, phone) {
  const cur = sessions.get(numberId);
  if (cur?.status === 'connected') throw new Error('This number is already linked.');
  const active = [...sessions.values()].filter((x) => !x.stopped).length;
  if (!cur && active >= MAX_SESSIONS) throw new Error('The service is full right now. Please try again later.');

  await destroy(numberId, true); // clean slate
  await connect(numberId, phone);

  // Wait (up to ~20s) for the code or an error
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const st = getState(numberId);
    if (st.code || st.status === 'error') return st;
  }
  return getState(numberId);
}

async function unlink(numberId) {
  const s = sessions.get(numberId);
  if (s?.sock && s.status === 'connected') {
    try { await s.sock.logout(); } catch {}
  }
  await destroy(numberId, true);
}

async function setPresence(numberId, online) {
  const s = sessions.get(numberId);
  if (s?.sock && s.status === 'connected') {
    await s.sock.sendPresenceUpdate(online ? 'available' : 'unavailable').catch(() => {});
  }
}

// Admin: stop a number's bot without deleting its login (used when suspending).
async function pause(numberId) { await destroy(numberId, false); }

// Admin: start it again after un-suspending.
async function resume(numberId) {
  const f = db.findNumber(numberId);
  if (f && f.number.linked && fs.existsSync(dirOf(numberId)) && !sessions.has(numberId)) await connect(numberId, null);
}

function stats() {
  let active = 0, connected = 0;
  for (const s of sessions.values()) {
    if (s.stopped) continue;
    active++;
    if (s.status === 'connected') connected++;
  }
  return { active, connected };
}

// On server start, bring back every number that was linked.
async function resumeAll() {
  for (const u of db.all()) {
    if (u.suspended) continue;
    for (const n of u.numbers) {
      if (n.linked && fs.existsSync(dirOf(n.id))) {
        connect(n.id, null).catch((e) => console.error('resume failed', short(n.id), e.message));
        await new Promise((r) => setTimeout(r, 1500)); // stagger
      }
    }
  }
}

module.exports = { getState, startLink, unlink, destroy, setPresence, resumeAll, pause, resume, stats };
