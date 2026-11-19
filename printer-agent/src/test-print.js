const path = require('path');
const { generateTestPdf } = require('./printing/testPage');
const { printDocument } = require('./printing/printSpooler');
const { discoverInstalledPrinters } = require('./discovery/printerDiscovery');

async function test() {
  console.log('Testing Windows printer output...');
  const printers = await discoverInstalledPrinters();
  if (printers.length === 0) {
    console.error('No printers found on Windows system.');
    process.exit(1);
  }

  const targetPrinter = printers[0].name;
  console.log(`Using target printer: "${targetPrinter}"`);

  const outputPath = path.join(__dirname, '..', 'spool', `standalone_test_${Date.now()}.pdf`);
  await generateTestPdf(targetPrinter, outputPath);
  console.log(`Generated test page at: ${outputPath}`);

  const res = await printDocument(outputPath, targetPrinter, { copies: 1 });
  console.log('Print result:', res);
}

test().catch(console.error);
