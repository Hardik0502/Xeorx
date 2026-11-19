const express = require('express');
const router = express.Router();
const earningsController = require('../controllers/earningsController');
const { requireOwnerAuth } = require('../middleware/auth');

router.get('/', requireOwnerAuth, earningsController.getEarnings);
router.get('/export-csv', requireOwnerAuth, earningsController.exportEarningsCSV);

module.exports = router;
