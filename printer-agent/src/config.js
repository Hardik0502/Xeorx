const path = require('path');
const fs = require('fs');

const configFilePath = path.join(__dirname, '..', '.agent-config.json');

function loadConfig() {
  const defaults = {
    serverUrl: process.env.SERVER_URL || 'https://xerox-lovat.vercel.app',
    machineName: process.env.COMPUTERNAME || require('os').hostname() || 'Windows-Print-Station',
    pairingToken: process.env.PAIRING_TOKEN || null,
    agentId: null,
    spoolDir: path.join(__dirname, '..', 'spool'),
    logDir: path.join(__dirname, '..', 'logs'),
    pollIntervalMs: 2000,
  };

  if (fs.existsSync(configFilePath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(configFilePath, 'utf8'));
      return { ...defaults, ...saved };
    } catch (e) {
      console.warn('Could not parse .agent-config.json, using defaults.');
    }
  }

  return defaults;
}

function saveConfig(updates) {
  const current = loadConfig();
  const merged = { ...current, ...updates };
  fs.writeFileSync(configFilePath, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

module.exports = {
  loadConfig,
  saveConfig,
};
