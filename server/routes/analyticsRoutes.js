const express = require('express');
const router = express.Router();
const analyticsController = require('../controllers/analyticsController');
const { requireOwnerAuth } = require('../middleware/auth');

router.get('/', requireOwnerAuth, analyticsController.getAnalytics);

module.exports = router;
