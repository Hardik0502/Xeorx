const db = require('../database/db');

let ioInstance = null;

function initSocketIO(io, queueService) {
  ioInstance = io;

  io.on('connection', (socket) => {
    // 1. Join Customer Tracking Room
    socket.on('join:order', ({ trackingToken }) => {
      if (trackingToken) {
        socket.join(`order_${trackingToken}`);
        console.log(`[Socket] Customer joined tracking room: order_${trackingToken}`);
      }
    });

    // 2. Join Owner Dashboard Room
    socket.on('join:owner', () => {
      socket.join('owner_room');
      console.log(`[Socket] Owner dashboard joined live monitoring room`);
    });

    // 3. Printer Agent Registration & Heartbeat
    socket.on('agent:register', async ({ pairingToken, machineName, installedPrinters }) => {
      try {
        const agentRes = await db.query(
          'SELECT * FROM printer_agents WHERE pairing_token = $1',
          [pairingToken]
        );

        if (agentRes.rows.length === 0) {
          socket.emit('agent:error', { message: 'Invalid or revoked pairing token.' });
          return;
        }

        const agent = agentRes.rows[0];
        socket.agentId = agent.id;
        socket.join(`agent_${agent.id}`);
        socket.join('printer_agents');

        await db.query(`
          UPDATE printer_agents
          SET machine_name = $2, is_active = TRUE, last_heartbeat_at = CURRENT_TIMESTAMP
          WHERE id = $1
        `, [agent.id, machineName || 'Windows Host']);

        // Update installed printers in DB if provided
        if (Array.isArray(installedPrinters) && installedPrinters.length > 0) {
          for (const p of installedPrinters) {
            const existingPrinter = await db.query(
              'SELECT id FROM printers WHERE windows_printer_name = $1',
              [p.name]
            );
            if (existingPrinter.rows.length > 0) {
              await db.query(`
                UPDATE printers
                SET status = 'idle', is_online = TRUE, last_seen_at = CURRENT_TIMESTAMP
                WHERE windows_printer_name = $1
              `, [p.name]);
            }
          }
        }

        socket.emit('agent:registered', {
          success: true,
          agentId: agent.id,
          message: 'Connected to Yash Xerox Cloud Engine.',
        });

        // Broadcast to owner dashboard
        io.to('owner_room').emit('printers:updated', { source: 'agent_connect' });
        console.log(`[Socket] 🖨️ Windows Printer Agent registered: ${machineName} (Agent ID: ${agent.id})`);
      } catch (err) {
        console.error('[Socket Error] agent:register:', err);
      }
    });

    // 4. Printer Agent Job Status Transition
    socket.on('agent:job_status', async ({ jobId, status, details }) => {
      console.log(`[Socket] Agent reports job ${jobId} status -> ${status}`);
      if (queueService && queueService.handleJobStatusUpdate) {
        await queueService.handleJobStatusUpdate(jobId, status, details);
      }
    });

    // 5. Agent Test Print Result
    socket.on('agent:test_print_result', ({ printerName, success, error }) => {
      io.to('owner_room').emit('printer:test_result', { printerName, success, error });
    });

    // Disconnect Handler
    socket.on('disconnect', async () => {
      if (socket.agentId) {
        console.log(`[Socket] Printer Agent ${socket.agentId} disconnected`);
        await db.query(
          'UPDATE printer_agents SET is_active = FALSE WHERE id = $1',
          [socket.agentId]
        );
      }
    });
  });

  return {
    notifyOwner: (event, data) => {
      if (ioInstance) {
        ioInstance.to('owner_room').emit(event, data);
      }
    },
    notifyOrderStatusChange: async (orderId, newStatus, details = {}) => {
      if (!ioInstance) return;
      try {
        const orderRes = await db.query('SELECT tracking_token, token_number FROM orders WHERE id = $1', [orderId]);
        if (orderRes.rows.length > 0) {
          const { tracking_token, token_number } = orderRes.rows[0];
          ioInstance.to(`order_${tracking_token}`).emit('order:status_updated', {
            orderId,
            tokenNumber: token_number,
            status: newStatus,
            details,
            updatedAt: new Date().toISOString(),
          });
        }
        // Also notify owner room
        ioInstance.to('owner_room').emit('order:status_updated', {
          orderId,
          status: newStatus,
          details,
          updatedAt: new Date().toISOString(),
        });
      } catch (err) {
        console.error('[Socket Error] notifyOrderStatusChange:', err);
      }
    },
    emitToPrinterAgent: (printerId, jobPayload) => {
      if (ioInstance) {
        // Broadcast job to connected printer agent room
        ioInstance.to('printer_agents').emit('printer:print_job', jobPayload);
      }
    },
    broadcastPrinterStatus: (printerId, status, extra = {}) => {
      if (ioInstance) {
        ioInstance.to('owner_room').emit('printer:status_change', {
          printerId,
          status,
          ...extra,
        });
      }
    },
    sendTestPrint: (windowsPrinterName) => {
      if (ioInstance) {
        ioInstance.to('printer_agents').emit('printer:test_print', {
          windowsPrinterName,
        });
      }
    },
  };
}

module.exports = {
  initSocketIO,
  getIO: () => ioInstance,
};
