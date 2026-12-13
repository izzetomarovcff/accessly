const path = require('path');

try {
  process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch {
  // .env is optional when variables come from the environment
}

const BOT_TOKEN = process.env.BOT_TOKEN;
const OWNER_ID = Number(process.env.OWNER_ID);

if (!BOT_TOKEN) throw new Error('BOT_TOKEN is not set (see .env.example)');
if (!OWNER_ID) throw new Error('OWNER_ID is not set (see .env.example)');

module.exports = {
  BOT_TOKEN,
  OWNER_ID,
  DB_PATH: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'accessly.db'),
  PAGE_SIZE: 8,
};
