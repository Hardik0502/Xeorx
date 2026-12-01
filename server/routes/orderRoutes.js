const express = require('express');
const router = express.Router();
const orderController = require('../controllers/orderController');
const { requireOwnerAuth, requireOwnerOrAgentAuth } = require('../middleware/auth');

// Public Customer Endpoints
router.post('/', orderController.createOrder);
router.get('/track/:trackingToken', orderController.getOrderByTrackingToken);

// Protected Document Download (Owner or Authenticated Paired Printer Agent only)
router.get('/documents/:docId/download', requireOwnerOrAgentAuth, orderController.downloadDocument);

// Protected Owner Dashboard Endpoints
router.get('/', requireOwnerAuth, orderController.getOrders);
router.post('/export-csv', requireOwnerAuth, orderController.exportOrdersCSV);
router.get('/export-csv', requireOwnerAuth, orderController.exportOrdersCSV);
router.post('/delete-operational-history', requireOwnerAuth, orderController.deleteOperationalHistory);
router.post('/:id/accept', requireOwnerAuth, orderController.acceptOrder);
router.post('/:id/reject', requireOwnerAuth, orderController.rejectOrder);
router.post('/:id/reaccept', requireOwnerAuth, orderController.reacceptOrder);
router.post('/:id/resume-printing', requireOwnerAuth, orderController.resumeOrderPrinting);
router.post('/:id/mark-ready', requireOwnerAuth, orderController.markOrderReady);
router.post('/:id/mark-completed', requireOwnerAuth, orderController.markOrderCompleted);

// Failed Print Job Management
router.get('/print-jobs/failed', requireOwnerAuth, orderController.getFailedPrintJobs);
router.post('/print-jobs/:jobId/retry', requireOwnerAuth, orderController.retryFailedPrintJob);
router.post('/print-jobs/:jobId/cancel', requireOwnerAuth, orderController.cancelFailedPrintJob);

module.exports = router;
