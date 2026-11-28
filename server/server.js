const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const dotenv = require('dotenv');
const { Server } = require('socket.io');

dotenv.config({ path: path.join(__dirname, '.env') });

const db = require('./database/db');
const migrate = require('./database/migrate');
const seed = require('./database/seed');
const { initSocketIO } = require('./sockets/socketHandler');
const queueService = require('./services/queueService');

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
const server = http.createServer(app);

// Initialize Socket.IO with broad production CORS support
const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';

const corsOriginChecker = (origin, callback) => {
  // Allow requests with no origin (like curl, postman, printer agent, native apps)
  if (!origin) return callback(null, true);
  // Allow vercel deployments, localhost, local IP, or custom domains
  if (
    origin.endsWith('.vercel.app') ||
    origin.includes('localhost') ||
    origin.includes('127.0.0.1') ||
    origin === clientUrl
  ) {
    return callback(null, true);
  }
  return callback(null, true);
};

const io = new Server(server, {
  cors: {
    origin: corsOriginChecker,
    credentials: true,
    methods: ['GET', 'POST'],
  },
});

const socketHub = initSocketIO(io, queueService);
queueService.setSocketHandler(socketHub);

// Middleware
app.use(cors({
  origin: corsOriginChecker,
  credentials: true,
}));
app.use(cookieParser());
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

// Static Document Uploads Folder (Protected in production or direct static serving)
const uploadDir = path.join(__dirname, 'uploads');
app.use('/uploads', express.static(uploadDir));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/printers', printerRoutes);
app.use('/api', serviceRoutes);
app.use('/api/earnings', earningsRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/qr', qrRoutes);

// Health Check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Yash Xerox Production API',
    time: new Date().toISOString(),
  });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('Unhandled Application Error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'An unexpected internal server error occurred.',
  });
});

const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    console.log('🚀 Initializing Yash Xerox Database & Services...');
    await db.initDB();
    await seed();

    server.listen(PORT, () => {
      console.log(`====================================================`);
      console.log(`🖨️  YASH XEROX BACKEND SERVER RUNNING ON PORT ${PORT}`);
      console.log(`📡 WebSocket Engine & Print Spooler Active`);
      console.log(`🌐 Counter QR Landing URL: ${clientUrl}`);
      console.log(`⚙️  Owner Dashboard URL: ${clientUrl}/yashxerox-dashboard`);
      console.log(`====================================================`);
    });
  } catch (err) {
    console.error('Fatal Server Boot Error:', err);
    process.exit(1);
  }
}

startServer();

module.exports = { app, server };
