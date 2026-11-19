const readline = require('readline');
const axios = require('axios');
const { loadConfig, saveConfig } = require('./config');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

async function main() {
  const config = loadConfig();
  console.log('\n======================================================');
  console.log('   🖨️  YASH XEROX WINDOWS PRINTER AGENT PAIRING');
  console.log('======================================================');
  console.log(`Cloud Server: ${config.serverUrl}`);
  console.log(`Machine Name: ${config.machineName}\n`);

  rl.question('👉 Enter the 8-character pairing code from your Dashboard: ', async (code) => {
    rl.close();
    const cleanCode = (code || '').trim().toUpperCase();

    if (!cleanCode) {
      console.error('❌ Error: Pairing code cannot be empty.');
      process.exit(1);
    }

    try {
      console.log(`\n⏳ Claiming pairing code ${cleanCode}...`);
      const res = await axios.post(`${config.serverUrl}/api/printers/pairing/claim`, {
        pairingCode: cleanCode,
        machineName: config.machineName,
      });

      if (res.data.success) {
        saveConfig({
          pairingToken: res.data.pairingToken,
          agentId: res.data.agentId,
        });

        console.log('🎉 PAIRING SUCCESSFUL!');
        console.log(`Device Token stored in .agent-config.json`);
        console.log('Now start the printer agent by running:');
        console.log('  npm start\n');
      } else {
        console.error('❌ Pairing failed:', res.data.message);
      }
    } catch (err) {
      console.error('❌ Connection or pairing error:', err.response?.data?.message || err.message);
    }
  });
}

main();
