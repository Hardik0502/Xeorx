const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { requireOwnerAuth } = require('../middleware/auth');

router.post('/login', authController.login);
router.post('/logout', authController.logout);
router.get('/me', requireOwnerAuth, authController.getMe);
router.post('/change-password', requireOwnerAuth, authController.changePassword);

module.exports = router;
