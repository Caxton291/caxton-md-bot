// Sends the verification (OTP) emails.
// Configure with SMTP_USER + SMTP_PASS (see .env.example). For Gmail, SMTP_PASS must be an App Password.
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const configured = !!(process.env.SMTP_USER && process.env.SMTP_PASS);
let transporter = null;
if (configured) {
  const nodemailer = require('nodemailer');
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || '465', 10),
    secure: (process.env.SMTP_SECURE || 'true') !== 'false',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

function html(code) {
  return `<!doctype html><html><body style="margin:0;background:#050b1f;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#050b1f;padding:28px 12px;"><tr><td align="center">
<table width="460" cellpadding="0" cellspacing="0" style="max-width:460px;background:#0d1b3d;border:1px solid #1c3166;border-radius:16px;">
<tr><td align="center" style="padding:28px 24px 8px;">
<img src="cid:logo@caxton" width="110" height="110" alt="${cfg.NAME}" style="border-radius:50%;display:block;">
</td></tr>
<tr><td align="center" style="padding:6px 24px 0;color:#eaf2ff;font-size:20px;font-weight:bold;">Verify your email</td></tr>
<tr><td align="center" style="padding:8px 28px;color:#93a8d1;font-size:14px;line-height:1.5;">Use this code to finish creating your ${cfg.NAME} account. It expires in 10 minutes.</td></tr>
<tr><td align="center" style="padding:14px 24px;">
<div style="display:inline-block;background:#050b1f;border:2px dashed #1da1ff;border-radius:12px;padding:14px 26px;color:#00e0ff;font-size:34px;font-weight:bold;letter-spacing:10px;">${code}</div>
</td></tr>
<tr><td align="center" style="padding:6px 28px 22px;color:#93a8d1;font-size:12px;line-height:1.5;">If you didn't request this, you can ignore this email.<br>Need help? ${cfg.PHONE_DISPLAY} · ${cfg.EMAIL}</td></tr>
<tr><td align="center" style="padding:12px;border-top:1px solid #1c3166;color:#6f86b5;font-size:11px;">Powered by ${cfg.COMPANY}</td></tr>
</table></td></tr></table></body></html>`;
}

async function sendOtp(to, code) {
  if (!transporter) {
    if (process.env.NODE_ENV === 'production') throw new Error('Email service is not configured.');
    console.log(`\n[DEV MODE - no SMTP configured] Verification code for ${to}: ${code}\n`);
    return;
  }
  const logo = path.join(__dirname, 'public', 'email-logo.png');
  await transporter.sendMail({
    from: `"${cfg.NAME}" <${process.env.SMTP_USER}>`,
    replyTo: cfg.EMAIL,
    to,
    subject: `${code} is your ${cfg.NAME} verification code`,
    text: `Your ${cfg.NAME} verification code is ${code}. It expires in 10 minutes.\nIf you didn't request this, ignore this email.\n\n${cfg.COMPANY} · ${cfg.PHONE_DISPLAY} · ${cfg.EMAIL}`,
    html: html(code),
    attachments: fs.existsSync(logo) ? [{ filename: 'logo.png', path: logo, cid: 'logo@caxton' }] : [],
  });
}

module.exports = { sendOtp, configured };
