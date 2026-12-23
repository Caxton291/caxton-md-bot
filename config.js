// Branding + contact details used across the site, emails and the bot.
module.exports = {
  NAME: 'Caxton MD Bot',
  COMPANY: 'Caxton Technologies',
  TAGLINE: 'Chat • Get Services • Stay Connected',
  PHONE_DISPLAY: '0798033844',
  PHONE_INTL: '254798033844',
  EMAIL: 'caxtontechnologies291@gmail.com',
  MAX_NUMBERS: parseInt(process.env.MAX_NUMBERS_PER_USER || '5', 10),
};
