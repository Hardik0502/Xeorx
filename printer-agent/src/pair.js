const readline = require('readline');
const axios = require('axios');
const os = require('os');
const { loadConfig, saveConfig } = require('./config');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function ask(question) {
  return new Promise((resolve) => rl.question(question, resolve));
}

async function main() {
  const config = loadConfig();
  console.log('\n======================================================');
  console.log('   YASH XEROX WINDOWS PRINTER AGENT PAIRING');
  console.log('======================================================');
  console.log(`Current Website/Server URL: ${config.serverUrl}`);
  console.log(`Machine Name:               ${config.machineName}\n`);

  const serverOverride = (await ask(`Website or Server URL (Press Enter for ${config.serverUrl}): `)).trim();
  const targetServerUrl = (serverOverride || config.serverUrl)
    .replace(/\/api\/?$/i, '')
    .replace(/\/+$/, '');
  const code = (await ask('Enter the 8-character pairing code from your Dashboard: ')).trim().toUpperCase();
  rl.close();

  if (!code) {
    console.error('Error: Pairing code cannot be empty.');
    process.exit(1);
  }

  try {
    console.log(`\nClaiming pairing code ${code} from ${targetServerUrl}...`);
    const res = await axios.post(`${targetServerUrl}/api/printers/pairing/claim`, {
      pairingCode: code,
      machineName: config.machineName,
      osInfo: `${os.platform()} ${os.release()} (${os.arch()})`,
      agentVersion: '1.1.0',
    });

    if (res.data.success) {
      saveConfig({
        serverUrl: targetServerUrl,
        pairingToken: res.data.pairingToken,
        agentId: res.data.agentId,
      });

      console.log('\nPAIRING SUCCESSFUL!');
      console.log('Device token stored securely in .agent-config.json');
      console.log('Start the agent now with: npm start');
      console.log('Or register automatic Windows startup with: powershell -ExecutionPolicy Bypass -File install-autostart.ps1\n');
    } else {
      console.error('Pairing failed:', res.data.message);
      process.exit(1);
    }
  } catch (err) {
    console.error('Connection or pairing error:', err.response?.data?.message || err.message);
    process.exit(1);
  }
}

main();
