const express = require('express');
const router = express.Router();
const qrController = require('../controllers/qrController');
const { requireOwnerAuth } = require('../middleware/auth');

router.get('/', qrController.getQRSettings);
router.put('/', requireOwnerAuth, qrController.updateQRSettings);

module.exports = router;
