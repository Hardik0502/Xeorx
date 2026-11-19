const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { loadConfig } = require('./config');
const { startSocketConnection } = require('./connection/socketClient');
const { discoverInstalledPrinters } = require('./discovery/printerDiscovery');

async function bootstrap() {
  const config = loadConfig();

  console.log('================================================================');
  console.log('  🖨️  YASH XEROX DEDICATED WINDOWS PRINTER AGENT v1.0.0');
  console.log('================================================================');
  console.log(`💻 Local Machine Host: ${config.machineName}`);
  console.log(`🌐 Backend Server URL: ${config.serverUrl}`);
  console.log(`🔑 Pairing Token:     ${config.pairingToken ? 'Configured ✅' : 'Not configured (Run npm run pair)'}`);
  console.log('----------------------------------------------------------------');

  const printers = await discoverInstalledPrinters();
  console.log(`🔍 Detected ${printers.length} Windows Print Drivers on this workstation:`);
  printers.forEach((p, idx) => {
    console.log(`   [${idx + 1}] ${p.name} (${p.driverName || p.type}) - Status: ${p.status}`);
  });
  console.log('----------------------------------------------------------------');

  if (!config.pairingToken) {
    console.warn('⚠️ AGENT NOT PAIRED YET:');
    console.warn('1. Open Dashboard -> "Printers" -> Click "Pair New Agent"');
    console.warn('2. Copy the 8-character pairing code');
    console.warn('3. Run "npm run pair" in printer-agent directory\n');
  }

  // Connect socket client
  startSocketConnection();
}

bootstrap().catch((err) => {
  console.error('Fatal Agent Boot Error:', err);
  process.exit(1);
});
