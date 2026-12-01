const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const dotenv = require('dotenv');
const { Server } = require('socket.io');

dotenv.config({ path: path.join(__dirname, '.env') });

const db = require('./database/db');
const seed = require('./database/seed');
const logger = require('./utils/logger');
const { initSocketIO } = require('./sockets/socketHandler');
const queueService = require('./services/queueService');
const storageService = require('./services/storageService');
const cleanupService = require('./services/cleanupService');
const { findLibreOfficeBinary } = require('./utils/printNormalizer');

// Route Imports
const authRoutes = require('./routes/authRoutes');
const orderRoutes = require('./routes/orderRoutes');
const uploadRoutes = require('./routes/uploadRoutes');
const printerRoutes = require('./routes/printerRoutes');
const serviceRoutes = require('./routes/serviceRoutes');
const earningsRoutes = require('./routes/earningsRoutes');
const analyticsRoutes = require('./routes/analyticsRoutes');
const qrRoutes = require('./routes/qrRoutes');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

const clientUrl = (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, '');
const extraAllowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const corsOriginChecker = (origin, callback) => {
  // Non-browser clients (Windows Printer Agent, server-to-server, curl) have no Origin header
  if (!origin) return callback(null, true);

  const normalized = origin.replace(/\/+$/, '');
  if (
    normalized === clientUrl ||
    extraAllowedOrigins.includes(normalized) ||
    normalized === 'https://xerox-lovat.vercel.app' ||
    /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(normalized)
  ) {
    return callback(null, true);
  }

  // Allow localhost & LAN IPs during development or shop-local usage
  if (
    process.env.NODE_ENV !== 'production' ||
    /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/i.test(normalized)
  ) {
    return callback(null, true);
  }

  logger.warn('SECURITY', 'Blocked disallowed CORS origin', { origin });
  return callback(new Error('Origin not allowed by CORS policy'), false);
};

const io = new Server(server, {
  cors: {
    origin: corsOriginChecker,
    credentials: true,
    methods: ['GET', 'POST'],
  },
  pingInterval: 20000,
  pingTimeout: 20000,
});

const socketHub = initSocketIO(io, queueService);
queueService.setSocketHandler(socketHub);

app.use(
  cors({
    origin: corsOriginChecker,
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Rate Limiters for sensitive endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Please wait a few minutes.' },
});

const pairingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many pairing requests. Please try again later.' },
});

const orderLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many order submissions. Please wait a moment.' },
});

app.use('/api/auth/login', authLimiter);
app.use('/api/printers/pairing', pairingLimiter);
app.use('/api/orders', (req, res, next) => {
  if (req.method === 'POST' && req.path === '/') return orderLimiter(req, res, next);
  next();
});

// API Routes (Note: Customer documents are NEVER served unauthenticated via static /uploads!)
app.use('/api/auth', authRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/printers', printerRoutes);
app.use('/api', serviceRoutes);
app.use('/api/earnings', earningsRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/qr', qrRoutes);

// Health Check (Reports DB, Storage Provider, LibreOffice, and Live Agent status)
app.get('/api/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    const agentRes = await db.query(
      'SELECT id, machine_name, is_active, last_heartbeat_at FROM printer_agents WHERE is_paired = TRUE AND is_revoked = FALSE'
    );
    const activeAgents = agentRes.rows.filter((a) => socketHub.isAgentOnline(a.id));

    return res.json({
      status: 'ok',
      service: 'Yash Xerox Production Backend',
      database: 'connected',
      storageProvider: storageService.getProviderName(),
      libreOfficeAvailable: Boolean(findLibreOfficeBinary()),
      connectedAgentsCount: activeAgents.length,
      pairedAgentsCount: agentRes.rows.length,
      shopTimezone: process.env.SHOP_TIMEZONE || 'Asia/Kolkata',
      time: new Date().toISOString(),
    });
  } catch (err) {
    logger.error('HEALTH', 'Health check failed', { error: err.message });
    return res.status(503).json({
      status: 'degraded',
      database: 'disconnected',
      error: err.message,
    });
  }
});

// Global Error Handler
app.use((err, req, res, next) => {
  logger.error('SERVER', 'Unhandled application error', {
    path: req.path,
    method: req.method,
    error: err.message,
  });
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'An unexpected internal server error occurred.',
  });
});

const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    console.log('🚀 Initializing Yash Xerox Production Database & Services...');
    await db.initDB();
    await seed();
    await queueService.recoverInterruptedJobsOnBoot();
    cleanupService.startCleanupScheduler();

    server.listen(PORT, () => {
      logger.info('SERVER', 'Yash Xerox backend listening', {
        port: PORT,
        storageProvider: storageService.getProviderName(),
        libreOfficeAvailable: Boolean(findLibreOfficeBinary()),
        clientUrl,
      });
    });
  } catch (err) {
    logger.error('SERVER', 'Fatal server boot error', { error: err.message });
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = { app, server, startServer };
