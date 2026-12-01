const express = require('express');
const router = express.Router();
const printerController = require('../controllers/printerController');
const { requireOwnerAuth } = require('../middleware/auth');

// Agent Pairing Claim (Public with single-use expiring pairing code)
router.post('/pairing/claim', printerController.claimPairing);

// Owner Protected Routes
router.get('/', requireOwnerAuth, printerController.getPrinters);
router.get('/agents', requireOwnerAuth, printerController.getAgents);
router.post('/agents/:id/revoke', requireOwnerAuth, printerController.revokeAgent);
router.get('/system-printers', requireOwnerAuth, printerController.getSystemPrinters);
router.post('/test-network', requireOwnerAuth, printerController.testNetworkPrinter);
router.post('/', requireOwnerAuth, printerController.addPrinter);
router.put('/:id', requireOwnerAuth, printerController.updatePrinter);
router.put('/:id/toggle-status', requireOwnerAuth, printerController.togglePrinterStatus);
router.delete('/:id', requireOwnerAuth, printerController.deletePrinter);
router.post('/:id/test-print', requireOwnerAuth, printerController.triggerTestPrint);
router.post('/pairing/generate', requireOwnerAuth, printerController.generatePairing);

module.exports = router;
