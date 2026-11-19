const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../database/db');
const { generateDailyToken, generateTrackingToken } = require('../utils/tokenGenerator');
const { calculateOrderTotal } = require('../utils/priceCalculator');
const { getProvisionalWaitingEstimate, getPrinterQueueEstimate } = require('../services/waitingTimeService');
const queueService = require('../services/queueService');
const socketHandler = require('../sockets/socketHandler');

// 1. Customer Order Submission
async function createOrder(req, res) {
  try {
    const { customerName, customerPhone, customerEmail, documents } = req.body;

    // Validation: Only documents required; name optional; phone/email not required
    if (!Array.isArray(documents) || documents.length === 0) {
      return res.status(400).json({ success: false, message: 'Please upload at least one document.' });
    }

    const finalCustomerName = (customerName && customerName.trim()) ? customerName.trim() : 'Customer';
    const finalCustomerPhone = (customerPhone && customerPhone.trim()) ? customerPhone.trim() : 'N/A';
    const finalCustomerEmail = (customerEmail && customerEmail.trim()) ? customerEmail.trim() : null;

    // Check shop status
    const shopSettingsRes = await db.query('SELECT is_open FROM shop_settings LIMIT 1');
    if (shopSettingsRes.rows.length > 0 && !shopSettingsRes.rows[0].is_open) {
      return res.status(403).json({
        success: false,
        message: 'The shop is currently closed for printing orders. Please check business hours.',
      });
    }

    // Independent price validation on the backend
    const priceCalculation = await calculateOrderTotal(documents);
    const now = new Date();
    const businessDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    // Atomic Daily Token Generation (e.g. YX-1, YX-2...)
    const { tokenNumber } = await generateDailyToken(businessDate);
    const trackingToken = generateTrackingToken();
    const orderId = 'ord_' + crypto.randomUUID();

    // Provisional waiting time estimate
    const waitEstimate = await getProvisionalWaitingEstimate(
      priceCalculation.totalPages,
      priceCalculation.totalCopies
    );

    // Customer record (create or find)
    let customerId = null;
    if (finalCustomerPhone !== 'N/A') {
      const existingCust = await db.query(
        'SELECT id FROM customers WHERE phone = $1',
        [finalCustomerPhone]
      );
      if (existingCust.rows.length > 0) {
        customerId = existingCust.rows[0].id;
      }
    }
    if (!customerId) {
      const newCust = await db.query(
        'INSERT INTO customers (name, phone, email) VALUES ($1, $2, $3) RETURNING id',
        [finalCustomerName, finalCustomerPhone, finalCustomerEmail]
      );
      customerId = newCust.rows[0].id;
    }

    // Database transaction to persist order, documents, items
    await db.transaction(async (tx) => {
      // 1. Insert Order
      await tx.query(`
        INSERT INTO orders (
          id, token_number, business_date, customer_id, customer_name, customer_phone, customer_email,
          status, total_documents, total_pages, total_copies, total_estimated_price,
          estimated_wait_minutes, tracking_token
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13)
      `, [
        orderId, tokenNumber, businessDate, customerId,
        finalCustomerName, finalCustomerPhone, finalCustomerEmail,
        documents.length, priceCalculation.totalPages, priceCalculation.totalCopies,
        priceCalculation.grandTotal, waitEstimate.estimatedMinutes, trackingToken
      ]);

      // 2. Insert Order Documents
      for (let i = 0; i < documents.length; i++) {
        const doc = documents[i];
        const docId = doc.id || ('doc_' + crypto.randomUUID());
        const printSettingsJson = typeof doc.printSettings === 'object'
          ? JSON.stringify(doc.printSettings)
          : (doc.printSettings || '{}');

        await tx.query(`
          INSERT INTO order_documents (
            id, order_id, original_name, stored_filename, file_path, file_size_bytes,
            mime_type, page_count, upload_status, print_settings, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'completed', $9, 'pending')
        `, [
          docId, orderId, doc.name || doc.originalName || `Document-${i+1}`,
          doc.storedFilename || path.basename(doc.filePath || 'doc.pdf'),
          doc.filePath || '', parseInt(doc.fileSizeBytes, 10) || 0,
          doc.mimeType || 'application/pdf', parseInt(doc.pageCount, 10) || 1,
          printSettingsJson
        ]);
      }

      // 3. Update or Insert Daily Earnings expected revenue
      const existingEarnings = await tx.query(
        'SELECT id FROM daily_earnings WHERE business_date = $1',
        [businessDate]
      );
      if (existingEarnings.rows.length === 0) {
        await tx.query(`
          INSERT INTO daily_earnings (business_date, total_orders, accepted_revenue)
          VALUES ($1, 1, $2)
        `, [businessDate, priceCalculation.grandTotal]);
      } else {
        await tx.query(`
          UPDATE daily_earnings
          SET total_orders = total_orders + 1,
              accepted_revenue = accepted_revenue + $2,
              updated_at = CURRENT_TIMESTAMP
          WHERE business_date = $1
        `, [businessDate, priceCalculation.grandTotal]);
      }

      // 4. Record Initial Status History
      await tx.query(`
        INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, remarks)
        VALUES ($1, NULL, 'pending', 'customer', 'Order placed by customer via counter QR code')
      `, [orderId]);
    });

    // Notify owner dashboard via Socket.IO
    const fullOrderRes = await db.query(`
      SELECT o.*,
             (SELECT json_agg(od.*) FROM order_documents od WHERE od.order_id = o.id) AS documents
      FROM orders o WHERE o.id = $1
    `, [orderId]);

    const createdOrder = fullOrderRes.rows[0];
    const io = socketHandler.getIO();
    if (io) {
      const orderPayload = {
        order: createdOrder,
        sound: true,
        message: `New Order Received! Token #${tokenNumber} (${documents.length} doc${documents.length > 1 ? 's' : ''})`,
      };
      io.to('owner_room').emit('order:new', orderPayload);
      io.emit('order:new', orderPayload);
    }

    return res.status(201).json({
      success: true,
      tokenNumber,
      trackingToken,
      orderId,
      estimatedAmount: priceCalculation.grandTotal,
      estimatedWaitRange: waitEstimate.formattedRange,
      totalDocuments: documents.length,
      totalPages: priceCalculation.totalPages,
      totalCopies: priceCalculation.totalCopies,
      customerName: finalCustomerName,
      message: 'Congrats! Thank you! Your print request has been sent perfectly.',
    });

  } catch (err) {
    console.error('Create Order Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to submit order. Please try again.' });
  }
}

// 2. Customer Live Order Tracking
async function getOrderByTrackingToken(req, res) {
  try {
    const { trackingToken } = req.params;

    const orderRes = await db.query(`
      SELECT o.*,
             p.name AS printer_name, p.model AS printer_model,
             (SELECT json_agg(od.*) FROM order_documents od WHERE od.order_id = o.id) AS documents,
             (SELECT json_agg(h.* ORDER BY h.created_at ASC) FROM order_status_history h WHERE h.order_id = o.id) AS history
      FROM orders o
      LEFT JOIN printers p ON o.printer_id = p.id
      WHERE o.tracking_token = $1
    `, [trackingToken]);

    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order tracking token not found.' });
    }

    const order = orderRes.rows[0];

    // Dynamic queue estimate
    let waitRange = `${order.estimated_wait_minutes || 5}–${(order.estimated_wait_minutes || 5) + 3} minutes`;
    if (order.printer_id && ['accepted', 'printing'].includes(order.status)) {
      const qEst = await getPrinterQueueEstimate(order.printer_id);
      waitRange = qEst.formattedRange;
    }

    return res.json({
      success: true,
      order: {
        ...order,
        estimatedWaitRange: waitRange,
      },
    });
  } catch (err) {
    console.error('Get Order Tracking Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve order status.' });
  }
}

// 3. Owner Dashboard Orders List
async function getOrders(req, res) {
  try {
    const { status, search, date, sortBy = 'newest', page = 1, limit = 50 } = req.query;

    const conditions = [];
    const params = [];
    let paramIndex = 1;

    // Status filter
    if (status && status !== 'all') {
      conditions.push(`o.status = $${paramIndex++}`);
      params.push(status);
    }

    // Search filter (Token e.g. YX-1, yx1, or 2, 22, Customer Name, Customer Phone)
    if (search && search.trim()) {
      const rawSearch = search.trim().toLowerCase();
      const searchTerm = `%${rawSearch}%`;
      // Clean query: strip non-alphanumeric, e.g. "yx-1" -> "yx1", "yx 22" -> "yx22"
      const cleanSearch = rawSearch.replace(/[^a-z0-9]/g, '');
      // Numeric part: e.g. "yx1" -> "1", "22" -> "22"
      const numSearch = cleanSearch.replace(/^yx/, '');

      conditions.push(`(
        LOWER(o.token_number) LIKE $${paramIndex} OR
        REPLACE(LOWER(o.token_number), '-', '') LIKE $${paramIndex + 1} OR
        REPLACE(LOWER(o.token_number), '-', '') LIKE '%' || $${paramIndex + 1} || '%' OR
        ($${paramIndex + 2} != '' AND o.token_number = 'YX-' || $${paramIndex + 2}) OR
        ($${paramIndex + 2} != '' AND o.token_number LIKE 'YX-%' || $${paramIndex + 2}) OR
        LOWER(o.customer_name) LIKE $${paramIndex} OR
        o.customer_phone LIKE $${paramIndex}
      )`);
      params.push(searchTerm, cleanSearch, numSearch);
      paramIndex += 3;
    }

    // Date filter: Default to today's fresh queue (24-hour reset) unless date='all' or specific date
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    if (date && date.trim() && date !== 'all') {
      conditions.push(`o.business_date = $${paramIndex++}`);
      params.push(date.trim());
    } else if (!date) {
      conditions.push(`o.business_date = $${paramIndex++}`);
      params.push(todayStr);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderDirection = sortBy === 'oldest' ? 'ASC' : 'DESC';

    const offset = (Math.max(1, parseInt(page, 10)) - 1) * parseInt(limit, 10);

    const countRes = await db.query(`SELECT COUNT(*) FROM orders o ${whereClause}`, params);
    const totalCount = parseInt(countRes.rows[0].count, 10);

    const ordersRes = await db.query(`
      SELECT o.*,
             p.name AS printer_name, p.windows_printer_name,
             (SELECT json_agg(od.*) FROM order_documents od WHERE od.order_id = o.id) AS documents
      FROM orders o
      LEFT JOIN printers p ON o.printer_id = p.id
      ${whereClause}
      ORDER BY o.created_at ${orderDirection}
      LIMIT $${paramIndex++} OFFSET $${paramIndex++}
    `, [...params, parseInt(limit, 10), offset]);

    // Today's summary counts (Direct completed flow - no separate ready count)
    const summaryRes = await db.query(`
      SELECT
        COUNT(*) AS total_today,
        COUNT(*) FILTER (WHERE status = 'pending') AS pending_count,
        COUNT(*) FILTER (WHERE status = 'accepted') AS accepted_count,
        COUNT(*) FILTER (WHERE status = 'printing') AS printing_count,
        0 AS ready_count,
        COUNT(*) FILTER (WHERE status = 'completed' OR status = 'ready') AS completed_count,
        COUNT(*) FILTER (WHERE status = 'rejected') AS rejected_count
      FROM orders
      WHERE business_date = $1
    `, [todayStr]);

    return res.json({
      success: true,
      orders: ordersRes.rows,
      pagination: {
        page: parseInt(page, 10),
        limit: parseInt(limit, 10),
        totalCount,
        totalPages: Math.ceil(totalCount / parseInt(limit, 10)),
      },
      summary: summaryRes.rows[0],
    });
  } catch (err) {
    console.error('Get Orders Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve orders.' });
  }
}

// 4. Accept Order (Triggers Physical Printing Workflow!)
async function acceptOrder(req, res) {
  try {
    const { id } = req.params;
    const { printerId, docPrinterMap } = req.body;

    let targetPrinterId = printerId;
    if (!targetPrinterId) {
      // Find default online printer or first online printer
      const defRes = await db.query('SELECT id, name FROM printers WHERE is_default = TRUE AND is_online = TRUE LIMIT 1');
      if (defRes.rows.length > 0) {
        targetPrinterId = defRes.rows[0].id;
      } else {
        const anyRes = await db.query('SELECT id, name FROM printers WHERE is_online = TRUE LIMIT 1');
        if (anyRes.rows.length > 0) {
          targetPrinterId = anyRes.rows[0].id;
        } else {
          return res.status(400).json({
            success: false,
            message: 'No online printers found. Please connect or activate a printer first.',
          });
        }
      }
    }

    // Verify printer
    const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [targetPrinterId]);
    if (printerRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Selected printer not found.' });
    }
    const printer = printerRes.rows[0];

    if (!printer.is_online || printer.status === 'disconnected') {
      return res.status(400).json({
        success: false,
        message: `Printer "${printer.name}" is currently disconnected. Please choose an active printer.`,
      });
    }

    // Lock and update order
    const orderRes = await db.query(
      "SELECT * FROM orders WHERE id = $1 FOR UPDATE",
      [id]
    );

    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const order = orderRes.rows[0];
    if (order.status !== 'pending' && order.status !== 'rejected') {
      return res.status(400).json({
        success: false,
        message: `Order cannot be accepted because it is already in "${order.status}" status.`,
      });
    }

    // Update status to accepted & assign primary printer
    await db.query(`
      UPDATE orders
      SET status = 'accepted', printer_id = $2, rejection_reason = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id, targetPrinterId]);

    // Record in history
    await db.query(`
      INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, printer_id, remarks)
      VALUES ($1, $2, 'accepted', 'owner', $3, 'Order approved by owner and dispatched to physical printer queue')
    `, [id, order.status, targetPrinterId]);

    // Enqueue documents to physical printer queue with smart routing & doc overrides!
    await queueService.enqueueOrderPrintJobs(id, targetPrinterId, docPrinterMap || {});

    // Notify customer tracking via Socket.IO
    const io = socketHandler.getIO();
    if (io) {
      io.to(`order_${order.tracking_token}`).emit('order:status_updated', {
        orderId: id,
        tokenNumber: order.token_number,
        status: 'accepted',
        printerName: printer.name,
        message: `Your order was accepted! Assigned to ${printer.name}. Printing starting shortly.`,
      });
      io.to('owner_room').emit('order:status_updated', {
        orderId: id,
        status: 'accepted',
        printerId: targetPrinterId,
        printerName: printer.name,
      });
    }

    return res.json({
      success: true,
      message: `Order #${order.token_number} approved! Print jobs sent to physical printer queue.`,
    });
  } catch (err) {
    console.error('Accept Order Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to accept order.' });
  }
}

// 5. Reject Order
async function rejectOrder(req, res) {
  try {
    const { id } = req.params;
    const { rejectionReason } = req.body;

    if (!rejectionReason || !rejectionReason.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a clear rejection reason for the customer.',
      });
    }

    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const order = orderRes.rows[0];

    // Update order
    await db.query(`
      UPDATE orders
      SET status = 'rejected', rejection_reason = $2, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id, rejectionReason.trim()]);

    // Record in history
    await db.query(`
      INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, remarks)
      VALUES ($1, $2, 'rejected', 'owner', $3)
    `, [id, order.status, rejectionReason.trim()]);

    // Update daily earnings: increment rejected count, deduct expected revenue if previously counted
    await db.query(`
      UPDATE daily_earnings
      SET rejected_orders = rejected_orders + 1,
          accepted_revenue = GREATEST(0, accepted_revenue - $2),
          updated_at = CURRENT_TIMESTAMP
      WHERE business_date = $1
    `, [order.business_date, order.total_estimated_price]);

    // Notify customer via Socket.IO
    const io = socketHandler.getIO();
    if (io) {
      io.to(`order_${order.tracking_token}`).emit('order:status_updated', {
        orderId: id,
        tokenNumber: order.token_number,
        status: 'rejected',
        rejectionReason: rejectionReason.trim(),
        message: `Order was declined by shop: ${rejectionReason.trim()}`,
      });
      io.to('owner_room').emit('order:status_updated', {
        orderId: id,
        status: 'rejected',
        rejectionReason: rejectionReason.trim(),
      });
    }

    return res.json({
      success: true,
      message: `Order #${order.token_number} rejected. Customer has been notified.`,
    });
  } catch (err) {
    console.error('Reject Order Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to reject order.' });
  }
}

// 6. Re-accept Previously Rejected Order
async function reacceptOrder(req, res) {
  try {
    const { id } = req.params;
    const { printerId, docPrinterMap } = req.body;

    if (!printerId) {
      return res.status(400).json({ success: false, message: 'Please select a printer to re-accept this order.' });
    }

    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const order = orderRes.rows[0];
    if (order.status !== 'rejected') {
      return res.status(400).json({ success: false, message: 'Only rejected orders can be re-accepted.' });
    }

    const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [printerId]);
    if (printerRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Printer not found.' });
    }
    const printer = printerRes.rows[0];

    // Re-accept: preserves original token and adds history event
    await db.query(`
      UPDATE orders
      SET status = 'accepted', printer_id = $2, rejection_reason = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id, printerId]);

    await db.query(`
      INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, printer_id, remarks)
      VALUES ($1, 'rejected', 'accepted', 'owner', $2, 'Order was re-accepted by owner and routed to printer queue')
    `, [id, printerId]);

    // Restore expected revenue
    await db.query(`
      UPDATE daily_earnings
      SET rejected_orders = GREATEST(0, rejected_orders - 1),
          accepted_orders = accepted_orders + 1,
          accepted_revenue = accepted_revenue + $2,
          updated_at = CURRENT_TIMESTAMP
      WHERE business_date = $1
    `, [order.business_date, order.total_estimated_price]);

    // Enqueue print jobs with smart routing & doc overrides!
    await queueService.enqueueOrderPrintJobs(id, printerId, docPrinterMap || {});

    // Notify customer
    const io = socketHandler.getIO();
    if (io) {
      io.to(`order_${order.tracking_token}`).emit('order:status_updated', {
        orderId: id,
        tokenNumber: order.token_number,
        status: 'accepted',
        printerName: printer.name,
        message: `Great news! Your order was re-accepted and sent to ${printer.name}.`,
      });
      io.to('owner_room').emit('order:status_updated', {
        orderId: id,
        status: 'accepted',
        printerId,
        printerName: printer.name,
      });
    }

    return res.json({
      success: true,
      message: `Order #${order.token_number} re-accepted and sent to physical printer queue.`,
    });
  } catch (err) {
    console.error('Re-accept Order Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to re-accept order.' });
  }
}

// 7. Mark Order Completed & Record Collected Revenue
async function markOrderCompleted(req, res) {
  try {
    const { id } = req.params;
    const { collectedAmount, paymentMethod = 'cash' } = req.body;

    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const order = orderRes.rows[0];
    const amountToCollect = parseFloat(collectedAmount) || parseFloat(order.total_estimated_price);

    await db.transaction(async (tx) => {
      await tx.query(`
        UPDATE orders
        SET status = 'completed', total_collected_price = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id, amountToCollect]);

      // Record payment
      await tx.query(`
        INSERT INTO payments (order_id, amount, payment_method, payment_status)
        VALUES ($1, $2, $3, 'completed')
      `, [id, amountToCollect, paymentMethod]);

      // Record in history
      await tx.query(`
        INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, remarks)
        VALUES ($1, $2, 'completed', 'owner', $3)
      `, [id, order.status, `Order marked completed. Payment of ₹${amountToCollect} collected via ${paymentMethod}`]);

      // Fetch pages and copies count for accurate accounting
      const orderPages = parseInt(order.total_pages, 10) || 1;
      const orderCopies = parseInt(order.total_copies, 10) || 1;

      // Update daily earnings: increment completed_orders, pages_printed, copies_printed, and collected revenue
      await tx.query(`
        INSERT INTO daily_earnings (
          business_date, total_orders, completed_orders, collected_revenue, completed_revenue, pages_printed, copies_printed
        ) VALUES ($1, 1, 1, $2, $2, $3, $4)
        ON CONFLICT (business_date) DO UPDATE
        SET completed_orders = daily_earnings.completed_orders + 1,
            collected_revenue = daily_earnings.collected_revenue + $2,
            completed_revenue = daily_earnings.completed_revenue + $2,
            pages_printed = daily_earnings.pages_printed + $3,
            copies_printed = daily_earnings.copies_printed + $4,
            updated_at = CURRENT_TIMESTAMP
      `, [order.business_date, amountToCollect, orderPages, orderCopies]);
    });

    let currentShopName = 'the shop';
    try {
      const sRes = await db.query('SELECT shop_name FROM shop_settings LIMIT 1');
      if (sRes.rows.length > 0 && sRes.rows[0].shop_name) {
        currentShopName = sRes.rows[0].shop_name;
      }
    } catch (e) {}

    const io = socketHandler.getIO();
    if (io) {
      io.to(`order_${order.tracking_token}`).emit('order:status_updated', {
        orderId: id,
        tokenNumber: order.token_number,
        status: 'completed',
        message: `Order completed! Thank you for choosing ${currentShopName}.`,
      });
      io.to('owner_room').emit('order:status_updated', { orderId: id, status: 'completed' });
    }

    return res.json({
      success: true,
      message: `Order #${order.token_number} marked completed and payment of ₹${amountToCollect} recorded!`,
    });
  } catch (err) {
    console.error('Mark Completed Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to mark order completed.' });
  }
}

// 8. Mark Order Ready / Completed (Direct completion flow)
async function markOrderReady(req, res) {
  // Direct to completed flow - no separate ready state
  return markOrderCompleted(req, res);
}

// 9. Document Download Endpoint
async function downloadDocument(req, res) {
  try {
    const { docId } = req.params;
    const docRes = await db.query('SELECT * FROM order_documents WHERE id = $1', [docId]);

    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }

    const doc = docRes.rows[0];
    let targetPath = doc.file_path ? path.resolve(doc.file_path) : null;

    if (!targetPath || !fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      // Fallback: check uploads directory with stored_filename
      if (doc.stored_filename) {
        const fallbackPath = path.join(__dirname, '..', 'uploads', doc.stored_filename);
        if (fs.existsSync(fallbackPath) && !fs.statSync(fallbackPath).isDirectory()) {
          targetPath = fallbackPath;
        }
      }
    }

    if (!targetPath || !fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      return res.status(404).json({ success: false, message: 'Document file not found on server disk.' });
    }

    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.original_name || 'document.pdf')}"`);
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');

    const fileStream = fs.createReadStream(targetPath);
    fileStream.on('error', (streamErr) => {
      console.error('File stream error during download:', streamErr);
      if (!res.headersSent) {
        res.status(500).json({ success: false, message: 'Error streaming file.' });
      }
    });
    fileStream.pipe(res);
  } catch (err) {
    console.error('Download Document Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to download document.' });
  }
}

// 10. Destructive Action: DELETE ALL ORDER RECORDS (Protected with strict safeguards)
async function deleteOperationalHistory(req, res) {
  try {
    const { password, confirmationText, filterType = 'all', startDate, endDate } = req.body;
    const ownerId = req.owner.id;

    // Strict Safeguards:
    // 1. Must type 'DELETE ALL' exactly
    if (confirmationText !== 'DELETE ALL') {
      return res.status(400).json({
        success: false,
        message: 'Security validation failed: You must type "DELETE ALL" to confirm this operation.',
      });
    }

    // 2. Re-authenticate owner password
    const ownerRes = await db.query('SELECT password_hash FROM owners WHERE id = $1', [ownerId]);
    if (ownerRes.rows.length === 0) {
      return res.status(401).json({ success: false, message: 'Owner verification failed.' });
    }

    const isMatch = await bcrypt.compare(password, ownerRes.rows[0].password_hash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Incorrect password. Operational history deletion cancelled.',
      });
    }

    // 3. Build conditions - CRITICAL SAFEGUARD: NEVER delete active printing jobs!
    const conditions = ["status NOT IN ('printing', 'spooling')"];
    const params = [];
    let paramIndex = 1;

    if (filterType === 'rejected_only') {
      conditions.push("status = 'rejected'");
    } else if (filterType === 'completed_only') {
      conditions.push("status = 'completed'");
    } else if (filterType === 'date_range' && startDate && endDate) {
      conditions.push(`business_date >= $${paramIndex++} AND business_date <= $${paramIndex++}`);
      params.push(startDate, endDate);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    // Execute within database transaction
    let deletedCount = 0;
    await db.transaction(async (tx) => {
      // Find orders to delete
      const toDeleteRes = await tx.query(`SELECT id FROM orders ${whereClause}`, params);
      deletedCount = toDeleteRes.rows.length;

      if (deletedCount > 0) {
        // Delete orders (CASCADE deletes order_documents, order_items, print_jobs, status history)
        await tx.query(`DELETE FROM orders ${whereClause}`, params);

        // Audit log
        await tx.query(`
          INSERT INTO audit_logs (user_id, action, target_type, details)
          VALUES ($1, 'DELETE_OPERATIONAL_HISTORY', 'orders', $2)
        `, [ownerId, `Deleted ${deletedCount} order records. Financial daily_earnings preserved.`]);
      }
    });

    console.log(`[Audit] Owner deleted ${deletedCount} order records. Daily earnings preserved.`);

    return res.json({
      success: true,
      deletedCount,
      message: `Successfully purged ${deletedCount} operational order records. Daily financial earnings remain intact.`,
    });
  } catch (err) {
    console.error('Delete Operational History Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to purge operational history.' });
  }
}

// 11. Export Orders to CSV
async function exportOrdersCSV(req, res) {
  try {
    const { startDate, endDate, status } = req.query;

    const conditions = [];
    const params = [];
    let paramIndex = 1;

    if (status && status !== 'all') {
      conditions.push(`status = $${paramIndex++}`);
      params.push(status);
    }
    if (startDate && endDate) {
      conditions.push(`business_date >= $${paramIndex++} AND business_date <= $${paramIndex++}`);
      params.push(startDate, endDate);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const ordersRes = await db.query(`
      SELECT o.token_number, o.business_date, o.customer_name, o.customer_phone,
             o.status, o.total_documents, o.total_pages, o.total_copies,
             o.total_estimated_price, o.total_collected_price, p.name AS printer_name,
             o.created_at
      FROM orders o
      LEFT JOIN printers p ON o.printer_id = p.id
      ${whereClause}
      ORDER BY o.created_at DESC
    `, params);

    // Build CSV string
    const headers = [
      'Token Number', 'Date', 'Customer Name', 'Phone', 'Status',
      'Documents', 'Pages', 'Copies', 'Estimated Price (INR)', 'Collected Price (INR)', 'Printer', 'Time'
    ];

    const rows = ordersRes.rows.map(o => [
      `"${o.token_number}"`,
      `"${o.business_date}"`,
      `"${(o.customer_name || '').replace(/"/g, '""')}"`,
      `"${o.customer_phone || ''}"`,
      `"${o.status}"`,
      o.total_documents,
      o.total_pages,
      o.total_copies,
      o.total_estimated_price,
      o.total_collected_price,
      `"${(o.printer_name || '').replace(/"/g, '""')}"`,
      `"${new Date(o.created_at).toLocaleString('en-IN')}"`,
    ]);

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="YashXerox-Orders-${Date.now()}.csv"`);
    return res.send(csvContent);
  } catch (err) {
    console.error('Export Orders CSV Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to export CSV.' });
  }
}

// 12. Resume Remaining Incomplete Files for an Order
async function resumeOrderPrinting(req, res) {
  try {
    const { id } = req.params;
    const { printerId } = req.body;

    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }
    const order = orderRes.rows[0];

    let targetPrinterId = printerId || order.printer_id;
    if (!targetPrinterId) {
      const defaultP = await db.query('SELECT id FROM printers WHERE is_online = TRUE LIMIT 1');
      if (defaultP.rows.length > 0) targetPrinterId = defaultP.rows[0].id;
      else return res.status(400).json({ success: false, message: 'No online printer available to resume.' });
    }

    const incompleteDocs = await db.query(
      "SELECT id FROM order_documents WHERE order_id = $1 AND status != 'completed'",
      [id]
    );

    if (incompleteDocs.rows.length === 0) {
      return res.json({ success: true, message: 'All documents in this order are already printed.' });
    }

    await db.query("UPDATE orders SET status = 'printing', printer_id = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1", [id, targetPrinterId]);

    for (const doc of incompleteDocs.rows) {
      const jobRes = await db.query('SELECT id FROM print_jobs WHERE order_document_id = $1', [doc.id]);
      if (jobRes.rows.length > 0) {
        const pjId = jobRes.rows[0].id;
        await db.query(`
          UPDATE print_jobs
          SET status = 'queued', printer_id = $2, error_message = NULL
          WHERE id = $1
        `, [pjId, targetPrinterId]);

        await db.query(`
          UPDATE printer_job_queue
          SET printer_id = $2, status = 'waiting', locked_at = NULL
          WHERE print_job_id = $1
        `, [pjId, targetPrinterId]);
      } else {
        const crypto = require('crypto');
        const newJobId = 'job_' + crypto.randomUUID();
        await db.query(`
          INSERT INTO print_jobs (id, order_id, order_document_id, printer_id, status)
          VALUES ($1, $2, $3, $4, 'queued')
        `, [newJobId, id, doc.id, targetPrinterId]);
        await db.query(`
          INSERT INTO printer_job_queue (printer_id, print_job_id, queue_order, status)
          VALUES ($1, $2, 999, 'waiting')
        `, [targetPrinterId, newJobId]);
      }
    }

    queueService.dispatchNextJobForPrinter(targetPrinterId);

    const io = socketHandler.getIO();
    if (io) {
      io.to('owner_room').emit('order:status_updated', { orderId: id, status: 'printing', printerId: targetPrinterId });
    }

    return res.json({
      success: true,
      message: `Resuming print execution for ${incompleteDocs.rows.length} remaining document(s).`,
    });
  } catch (err) {
    console.error('Resume Order Printing Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to resume printing.' });
  }
}

module.exports = {
  createOrder,
  getOrderByTrackingToken,
  getOrders,
  acceptOrder,
  rejectOrder,
  reacceptOrder,
  resumeOrderPrinting,
  markOrderCompleted,
  markOrderReady,
  downloadDocument,
  deleteOperationalHistory,
  exportOrdersCSV,
};
