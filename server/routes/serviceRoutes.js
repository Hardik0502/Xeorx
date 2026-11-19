const express = require('express');
const router = express.Router();
const serviceController = require('../controllers/serviceController');
const { requireOwnerAuth } = require('../middleware/auth');

// Public endpoints
router.get('/services', serviceController.getServices);
router.get('/settings', serviceController.getSettings);

// Protected endpoints
router.post('/services', requireOwnerAuth, serviceController.createService);
router.put('/services/:id', requireOwnerAuth, serviceController.updateService);
router.delete('/services/:id', requireOwnerAuth, serviceController.deleteService);
router.put('/settings', requireOwnerAuth, serviceController.updateSettings);
router.put('/bulk-update', requireOwnerAuth, serviceController.bulkUpdateServicesAndSettings);

module.exports = router;
