const crypto = require('crypto');
const db = require('../database/db');
const logger = require('../utils/logger');
const { getShopDateString } = require('../utils/dateUtils');

let ioInstance = null;
let hubMethods = null;

async function getAuthoritativeTodaySummary(businessDate = null) {
  const todayStr = businessDate || getShopDateString();
  const res = await db.query(
    `
    SELECT
      COUNT(*)::int AS total_today,
      COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
      COUNT(*) FILTER (WHERE status = 'accepted')::int AS accepted_count,
      COUNT(*) FILTER (WHERE status = 'printing')::int AS printing_count,
      COUNT(*) FILTER (WHERE status = 'completed' OR status = 'ready')::int AS completed_count,
      COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected_count
    FROM orders
    WHERE business_date = $1
  `,
    [todayStr]
  );
  const row = res.rows[0] || {};
  return {
    business_date: todayStr,
    total_today: Number(row.total_today || 0),
    pending_count: Number(row.pending_count || 0),
    accepted_count: Number(row.accepted_count || 0),
    printing_count: Number(row.printing_count || 0),
    completed_count: Number(row.completed_count || 0),
    rejected_count: Number(row.rejected_count || 0),
  };
}

function initSocketIO(io, queueService) {
  ioInstance = io;

  io.on('connection', (socket) => {
    socket.on('join:order', ({ trackingToken }) => {
      if (trackingToken) {
        socket.join(`order_${trackingToken}`);
      }
    });

    socket.on('join:owner', async () => {
      socket.join('owner_room');
      logger.info('SOCKET', 'Owner dashboard joined monitoring room', { socketId: socket.id });
      try {
        const summary = await getAuthoritativeTodaySummary();
        socket.emit('orders:summary_sync', {
          eventId: crypto.randomUUID(),
          summary,
          timestamp: new Date().toISOString(),
        });
      } catch (e) {}
    });

    // Windows Printer Agent Registration & Discovery Sync
    socket.on('agent:register', async ({ pairingToken, machineName, installedPrinters, agentVersion, osInfo }) => {
      try {
        if (!pairingToken) {
          socket.emit('agent:error', { code: 'MISSING_TOKEN', message: 'Pairing token is required.' });
          return;
        }

        const agentRes = await db.query(
          'SELECT * FROM printer_agents WHERE pairing_token = $1',
          [pairingToken]
        );

        if (agentRes.rows.length === 0) {
          socket.emit('agent:error', { code: 'INVALID_TOKEN', message: 'Invalid pairing token.' });
          return;
        }

        const agent = agentRes.rows[0];
        if (agent.is_revoked) {
          socket.emit('agent:error', {
            code: 'AGENT_REVOKED',
            message: 'This Windows PC access has been revoked by the shop owner. Re-pair to reconnect.',
          });
          socket.disconnect(true);
          return;
        }

        socket.agentId = agent.id;
        socket.join(`agent_${agent.id}`);
        socket.join('printer_agents');

        const printersJson = JSON.stringify(Array.isArray(installedPrinters) ? installedPrinters : []);
        const remoteIp = socket.handshake?.address || null;

        await db.query(
          `
          UPDATE printer_agents
          SET machine_name = $2,
              is_active = TRUE,
              is_paired = TRUE,
              agent_version = COALESCE($3, agent_version),
              os_info = COALESCE($4, os_info),
              last_ip = COALESCE($5, last_ip),
              installed_printers_json = $6,
              last_heartbeat_at = CURRENT_TIMESTAMP
          WHERE id = $1
        `,
          [agent.id, machineName || agent.machine_name || 'Windows Host', agentVersion || '1.1.0', osInfo || 'Windows', remoteIp, printersJson]
        );

        // Reconcile registered printers with actual Windows installed printers
        if (Array.isArray(installedPrinters)) {
          const installedMap = new Map();
          for (const p of installedPrinters) {
            if (p && p.name) {
              installedMap.set(p.name.trim().toLowerCase(), p);
            }
          }

          const registeredRes = await db.query(
            'SELECT * FROM printers WHERE agent_id = $1 OR agent_id IS NULL',
            [agent.id]
          );

          for (const reg of registeredRes.rows) {
            const match = installedMap.get((reg.windows_printer_name || '').trim().toLowerCase());
            if (match) {
              const hardwareOnline = match.isOnline !== false && match.status !== 'offline' && match.status !== 'error';
              const newStatus = !reg.is_enabled
                ? 'disconnected'
                : hardwareOnline
                ? reg.status === 'busy'
                  ? 'busy'
                  : 'idle'
                : 'disconnected';
              await db.query(
                `
                UPDATE printers
                SET agent_id = COALESCE(agent_id, $2),
                    driver_name = COALESCE($3, driver_name),
                    port_name = COALESCE($4, port_name),
                    is_online = $5,
                    status = $6,
                    last_error = $7,
                    last_seen_at = CURRENT_TIMESTAMP,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
              `,
                [
                  reg.id,
                  agent.id,
                  match.driverName || null,
                  match.portName || null,
                  Boolean(reg.is_enabled && hardwareOnline),
                  newStatus,
                  match.errorMessage || null,
                ]
              );
            } else if (reg.agent_id === agent.id) {
              // Printer removed or missing in Windows on this agent
              await db.query(
                `
                UPDATE printers
                SET is_online = FALSE,
                    status = 'disconnected',
                    last_error = 'Printer driver not found on connected Windows PC.',
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $1
              `,
                [reg.id]
              );
            }
          }
        }

        socket.emit('agent:registered', {
          success: true,
          agentId: agent.id,
          machineName: machineName || agent.machine_name,
          message: 'Connected securely to Yash Xerox Cloud Backend.',
        });

        io.to('owner_room').emit('printers:updated', { source: 'agent_connect', agentId: agent.id });
        io.to('owner_room').emit('agents:updated', { agentId: agent.id, isActive: true });

        logger.info('AGENT', 'Windows Printer Agent connected', {
          agentId: agent.id,
          machineName: machineName || agent.machine_name,
          discoveredCount: Array.isArray(installedPrinters) ? installedPrinters.length : 0,
        });

        // Resume queued jobs for online printers belonging to this agent
        if (queueService && queueService.dispatchQueuedJobsForAgent) {
          queueService.dispatchQueuedJobsForAgent(agent.id).catch((e) => {
            logger.warn('QUEUE', 'Error dispatching queued jobs on agent connect', { error: e.message });
          });
        }
      } catch (err) {
        logger.error('AGENT', 'agent:register failed', { error: err.message });
        socket.emit('agent:error', { code: 'REGISTER_FAILED', message: 'Failed to register agent.' });
      }
    });

    // Heartbeat & Live Printer Health Sync
    socket.on('agent:heartbeat', async ({ installedPrinters } = {}) => {
      if (!socket.agentId) return;
      try {
        const agentCheck = await db.query(
          'SELECT id, is_revoked FROM printer_agents WHERE id = $1',
          [socket.agentId]
        );
        if (agentCheck.rows.length === 0 || agentCheck.rows[0].is_revoked) {
          socket.emit('agent:error', {
            code: 'AGENT_REVOKED',
            message: 'Agent access was revoked by shop owner.',
          });
          socket.disconnect(true);
          return;
        }

        const updates = ['last_heartbeat_at = CURRENT_TIMESTAMP', 'is_active = TRUE'];
        const params = [socket.agentId];
        if (Array.isArray(installedPrinters)) {
          updates.push('installed_printers_json = $2');
          params.push(JSON.stringify(installedPrinters));
        }

        await db.query(
          `UPDATE printer_agents SET ${updates.join(', ')} WHERE id = $1`,
          params
        );

        if (Array.isArray(installedPrinters)) {
          const installedMap = new Map();
          for (const p of installedPrinters) {
            if (p && p.name) installedMap.set(p.name.trim().toLowerCase(), p);
          }
          const regRes = await db.query('SELECT * FROM printers WHERE agent_id = $1', [socket.agentId]);
          let changed = false;
          for (const reg of regRes.rows) {
            const match = installedMap.get((reg.windows_printer_name || '').trim().toLowerCase());
            const hardwareOnline = match && match.isOnline !== false && match.status !== 'offline' && match.status !== 'error';
            const nextOnline = Boolean(reg.is_enabled && hardwareOnline);
            const nextErr = !match
              ? 'Printer not detected in Windows Printers & Scanners.'
              : match.errorMessage || null;
            if (Boolean(reg.is_online) !== nextOnline || (reg.last_error || null) !== nextErr) {
              changed = true;
              await db.query(
                `UPDATE printers SET is_online = $2, status = $3, last_error = $4, last_seen_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [
                  reg.id,
                  nextOnline,
                  nextOnline ? (reg.status === 'busy' ? 'busy' : 'idle') : 'disconnected',
                  nextErr,
                ]
              );
            }
          }
          if (changed) {
            io.to('owner_room').emit('printers:updated', { source: 'heartbeat', agentId: socket.agentId });
          }
        }
      } catch (err) {
        logger.warn('AGENT', 'Heartbeat error', { agentId: socket.agentId, error: err.message });
      }
    });

    // Job State Updates from Printer Agent
    socket.on('agent:job_status', async ({ jobId, status, details }) => {
      if (!socket.agentId) {
        socket.emit('agent:error', { code: 'UNAUTHORIZED', message: 'Unauthenticated agent cannot update jobs.' });
        return;
      }
      logger.info('PRINT_JOB', `Agent status update -> ${status}`, {
        agentId: socket.agentId,
        jobId,
        status,
        error: details?.errorMessage,
      });
      if (queueService && queueService.handleJobStatusUpdate) {
        await queueService.handleJobStatusUpdate(jobId, status, details || {}, socket.agentId);
      }
    });

    // Real Test Print Result
    socket.on('agent:test_print_result', async ({ printerId, printerName, success, error }) => {
      if (printerId && !success && error) {
        await db.query('UPDATE printers SET last_error = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [
          printerId,
          error,
        ]).catch(() => {});
      }
      io.to('owner_room').emit('printer:test_result', {
        eventId: crypto.randomUUID(),
        printerId,
        printerName,
        success: Boolean(success),
        error: error || null,
        message: success
          ? `Real test page spooled cleanly to "${printerName}".`
          : `Test print failed on "${printerName}": ${error || 'Unknown spooler error'}`,
      });
    });

    // Disconnect Handler
    socket.on('disconnect', async () => {
      if (socket.agentId) {
        // Check if another socket for same agentId is still connected
        const room = io.sockets.adapter.rooms.get(`agent_${socket.agentId}`);
        if (!room || room.size === 0) {
          logger.warn('AGENT', 'Windows Printer Agent disconnected', { agentId: socket.agentId });
          await db.query('UPDATE printer_agents SET is_active = FALSE WHERE id = $1', [socket.agentId]).catch(() => {});
          await db.query(
            "UPDATE printers SET is_online = FALSE, status = 'disconnected', last_error = 'Shop Windows PC is offline', updated_at = CURRENT_TIMESTAMP WHERE agent_id = $1",
            [socket.agentId]
          ).catch(() => {});
          io.to('owner_room').emit('printers:updated', { source: 'agent_disconnect', agentId: socket.agentId });
          io.to('owner_room').emit('agents:updated', { agentId: socket.agentId, isActive: false });
        }
      }
    });
  });

  hubMethods = {
    getAuthoritativeTodaySummary,
    notifyOwner: (event, data = {}) => {
      if (ioInstance) {
        ioInstance.to('owner_room').emit(event, {
          eventId: data.eventId || crypto.randomUUID(),
          ...data,
          timestamp: data.timestamp || new Date().toISOString(),
        });
      }
    },
    notifyNewOrder: async (order, message) => {
      if (!ioInstance) return;
      try {
        const summary = await getAuthoritativeTodaySummary(order.business_date);
        ioInstance.to('owner_room').emit('order:new', {
          eventId: crypto.randomUUID(),
          orderId: order.id,
          tokenNumber: order.token_number,
          previousStatus: null,
          newStatus: order.status || 'pending',
          order,
          summary,
          sound: true,
          message,
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        logger.error('SOCKET', 'notifyNewOrder failed', { error: err.message });
      }
    },
    notifyOrderStatusChange: async (orderId, newStatus, details = {}) => {
      if (!ioInstance) return;
      try {
        const orderRes = await db.query(
          `SELECT o.*, p.name AS printer_name, p.windows_printer_name,
                  (SELECT json_agg(od.*) FROM order_documents od WHERE od.order_id = o.id) AS documents
           FROM orders o
           LEFT JOIN printers p ON o.printer_id = p.id
           WHERE o.id = $1`,
          [orderId]
        );
        if (orderRes.rows.length > 0) {
          const ord = orderRes.rows[0];
          const summary = await getAuthoritativeTodaySummary(ord.business_date);
          const eventId = crypto.randomUUID();
          const payload = {
            eventId,
            orderId,
            tokenNumber: ord.token_number,
            previousStatus: details.previousStatus || null,
            newStatus,
            status: newStatus,
            order: ord,
            summary,
            details,
            updatedAt: new Date().toISOString(),
          };
          ioInstance.to(`order_${ord.tracking_token}`).emit('order:status_updated', payload);
          ioInstance.to('owner_room').emit('order:status_updated', payload);
        }
      } catch (err) {
        logger.error('SOCKET', 'notifyOrderStatusChange failed', { orderId, error: err.message });
      }
    },
    emitToPrinterAgent: (agentId, jobPayload) => {
      if (!ioInstance) return false;
      if (agentId) {
        const room = ioInstance.sockets.adapter.rooms.get(`agent_${agentId}`);
        if (!room || room.size === 0) return false;
        ioInstance.to(`agent_${agentId}`).emit('printer:print_job', jobPayload);
        return true;
      }
      const fallbackRoom = ioInstance.sockets.adapter.rooms.get('printer_agents');
      if (!fallbackRoom || fallbackRoom.size === 0) return false;
      ioInstance.to('printer_agents').emit('printer:print_job', jobPayload);
      return true;
    },
    isAgentOnline: (agentId) => {
      if (!ioInstance) return false;
      if (agentId) {
        const room = ioInstance.sockets.adapter.rooms.get(`agent_${agentId}`);
        return Boolean(room && room.size > 0);
      }
      const fallbackRoom = ioInstance.sockets.adapter.rooms.get('printer_agents');
      return Boolean(fallbackRoom && fallbackRoom.size > 0);
    },
    broadcastPrinterStatus: (printerId, status, extra = {}) => {
      if (ioInstance) {
        ioInstance.to('owner_room').emit('printer:status_change', {
          eventId: crypto.randomUUID(),
          printerId,
          status,
          ...extra,
          timestamp: new Date().toISOString(),
        });
      }
    },
    sendTestPrint: (agentId, printerId, windowsPrinterName) => {
      if (!ioInstance) return false;
      const targetRoom = agentId ? `agent_${agentId}` : 'printer_agents';
      const room = ioInstance.sockets.adapter.rooms.get(targetRoom);
      if (!room || room.size === 0) return false;
      ioInstance.to(targetRoom).emit('printer:test_print', {
        printerId,
        windowsPrinterName,
      });
      return true;
    },
  };
  return hubMethods;
}

module.exports = {
  initSocketIO,
  getAuthoritativeTodaySummary,
  getIO: () => ioInstance,
  notifyOwner: (...args) => hubMethods?.notifyOwner(...args),
  notifyNewOrder: (...args) => hubMethods?.notifyNewOrder(...args),
  notifyOrderStatusChange: (...args) => hubMethods?.notifyOrderStatusChange(...args),
  emitToPrinterAgent: (...args) => (hubMethods ? hubMethods.emitToPrinterAgent(...args) : false),
  isAgentOnline: (...args) => (hubMethods ? hubMethods.isAgentOnline(...args) : false),
  broadcastPrinterStatus: (...args) => hubMethods?.broadcastPrinterStatus(...args),
  sendTestPrint: (...args) => (hubMethods ? hubMethods.sendTestPrint(...args) : false),
};
