const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../database/db');
const logger = require('../utils/logger');
const { getShopDateString } = require('../utils/dateUtils');
const { generateDailyToken, generateTrackingToken } = require('../utils/tokenGenerator');
const { calculateOrderTotal } = require('../utils/priceCalculator');
const { getProvisionalWaitingEstimate, getPrinterQueueEstimate } = require('../services/waitingTimeService');
const queueService = require('../services/queueService');
const storageService = require('../services/storageService');
const cleanupService = require('../services/cleanupService');
const socketHandler = require('../sockets/socketHandler');

// 1. Customer Order Submission (Authoritative DB Verification & Pricing)
async function createOrder(req, res) {
  try {
    const { customerName, customerPhone, customerEmail, documents } = req.body;

    if (!Array.isArray(documents) || documents.length === 0) {
      return res.status(400).json({ success: false, message: 'Please upload at least one document.' });
    }

    const finalCustomerName = customerName && customerName.trim() ? customerName.trim() : 'Customer';
    const finalCustomerPhone = customerPhone && customerPhone.trim() ? customerPhone.trim() : 'N/A';
    const finalCustomerEmail = customerEmail && customerEmail.trim() ? customerEmail.trim() : null;

    // Check shop open status
    const shopSettingsRes = await db.query('SELECT is_open FROM shop_settings LIMIT 1');
    if (shopSettingsRes.rows.length > 0 && !shopSettingsRes.rows[0].is_open) {
      return res.status(403).json({
        success: false,
        message: 'The shop is currently closed for printing orders. Please check business hours.',
      });
    }

    // Verify every document against uploaded_documents in DB (never trust frontend pageCount/price!)
    const verifiedDocuments = [];
    for (let i = 0; i < documents.length; i++) {
      const clientDoc = documents[i];
      const lookupId = clientDoc.documentId || clientDoc.id || null;
      const lookupFilename = clientDoc.storedFilename || null;

      let dbDocRes;
      if (lookupId) {
        dbDocRes = await db.query('SELECT * FROM uploaded_documents WHERE id = $1', [lookupId]);
      }
      if ((!dbDocRes || dbDocRes.rows.length === 0) && lookupFilename) {
        dbDocRes = await db.query(
          'SELECT * FROM uploaded_documents WHERE stored_filename = $1 OR raw_storage_key LIKE $2',
          [lookupFilename, `%${lookupFilename}`]
        );
      }

      if (!dbDocRes || dbDocRes.rows.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'DOCUMENT_NOT_VERIFIED',
          message: `Document "${clientDoc.originalName || clientDoc.name || `#${i + 1}`}" has not been stored on the server. Please re-upload it.`,
        });
      }

      const uploaded = dbDocRes.rows[0];
      if (uploaded.processing_status !== 'ready') {
        return res.status(400).json({
          success: false,
          code: 'DOCUMENT_NOT_READY',
          message:
            uploaded.error_message ||
            `Document "${uploaded.original_name}" is still ${uploaded.processing_status} and cannot be checked out yet.`,
        });
      }

      const verifiedPages = parseInt(uploaded.page_count, 10);
      if (!Number.isInteger(verifiedPages) || verifiedPages < 1) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_PAGE_COUNT',
          message: `Verified page count is missing for "${uploaded.original_name}". Please re-upload the document.`,
        });
      }

      verifiedDocuments.push({
        uploadedDocumentId: uploaded.id,
        originalName: uploaded.original_name,
        storedFilename: uploaded.stored_filename,
        storageProvider: uploaded.storage_provider,
        storageKey: uploaded.storage_key,
        filePath:
          uploaded.storage_provider === 'local'
            ? storageService.resolveLocalPath(uploaded.storage_key)
            : uploaded.storage_key,
        sha256Checksum: uploaded.sha256_checksum,
        fileSizeBytes: Number(uploaded.file_size_bytes),
        mimeType: uploaded.mime_type,
        pageCount: verifiedPages,
        expiresAt: uploaded.expires_at,
        printSettings: clientDoc.printSettings || {},
      });
    }

    // Independent authoritative price calculation using DB page counts & DB services
    const priceCalculation = await calculateOrderTotal(verifiedDocuments);
    const businessDate = getShopDateString();

    const { tokenNumber } = await generateDailyToken(businessDate);
    const trackingToken = generateTrackingToken();
    const orderId = 'ord_' + crypto.randomUUID();

    const waitEstimate = await getProvisionalWaitingEstimate(
      priceCalculation.totalPages,
      priceCalculation.totalCopies
    );

    let customerId = null;
    if (finalCustomerPhone !== 'N/A') {
      const existingCust = await db.query('SELECT id FROM customers WHERE phone = $1', [
        finalCustomerPhone,
      ]);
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

    await db.transaction(async (tx) => {
      await tx.query(
        `
        INSERT INTO orders (
          id, token_number, business_date, customer_id, customer_name, customer_phone, customer_email,
          status, total_documents, total_pages, total_copies, total_estimated_price,
          estimated_wait_minutes, tracking_token
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13)
      `,
        [
          orderId,
          tokenNumber,
          businessDate,
          customerId,
          finalCustomerName,
          finalCustomerPhone,
          finalCustomerEmail,
          verifiedDocuments.length,
          priceCalculation.totalPages,
          priceCalculation.totalCopies,
          priceCalculation.grandTotal,
          waitEstimate.estimatedMinutes,
          trackingToken,
        ]
      );

      for (let i = 0; i < verifiedDocuments.length; i++) {
        const doc = verifiedDocuments[i];
        const docId = 'doc_' + crypto.randomUUID();
        const printSettingsJson =
          typeof doc.printSettings === 'object'
            ? JSON.stringify(doc.printSettings)
            : doc.printSettings || '{}';

        await tx.query(
          `
          INSERT INTO order_documents (
            id, order_id, uploaded_document_id, original_name, stored_filename, file_path,
            storage_provider, storage_key, sha256_checksum, file_size_bytes, mime_type,
            page_count, upload_status, print_settings, status, expires_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'completed', $13, 'pending', $14)
        `,
          [
            docId,
            orderId,
            doc.uploadedDocumentId,
            doc.originalName,
            doc.storedFilename,
            doc.filePath,
            doc.storageProvider,
            doc.storageKey,
            doc.sha256Checksum,
            doc.fileSizeBytes,
            doc.mimeType,
            doc.pageCount,
            printSettingsJson,
            doc.expiresAt || null,
          ]
        );
      }

      await tx.query(
        `
        INSERT INTO daily_earnings (business_date, total_orders, accepted_revenue)
        VALUES ($1, 1, $2)
        ON CONFLICT (business_date) DO UPDATE
        SET total_orders = daily_earnings.total_orders + 1,
            accepted_revenue = daily_earnings.accepted_revenue + $2,
            updated_at = CURRENT_TIMESTAMP
      `,
        [businessDate, priceCalculation.grandTotal]
      );

      await tx.query(
        `
        INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, remarks)
        VALUES ($1, NULL, 'pending', 'customer', 'Order placed by customer via counter QR code')
      `,
        [orderId]
      );
    });

    const fullOrderRes = await db.query(
      `
      SELECT o.*,
             (SELECT json_agg(od.*) FROM order_documents od WHERE od.order_id = o.id) AS documents
      FROM orders o WHERE o.id = $1
    `,
      [orderId]
    );

    const createdOrder = fullOrderRes.rows[0];
    const ioHub = socketHandler;
    const msg = `New Order Received! Token #${tokenNumber} (${verifiedDocuments.length} doc${verifiedDocuments.length > 1 ? 's' : ''})`;

    if (ioHub.getIO()) {
      const summary = await ioHub.getAuthoritativeTodaySummary(businessDate);
      const eventPayload = {
        eventId: crypto.randomUUID(),
        orderId,
        tokenNumber,
        previousStatus: null,
        newStatus: 'pending',
        order: createdOrder,
        summary,
        sound: true,
        message: msg,
        timestamp: new Date().toISOString(),
      };
      ioHub.getIO().to('owner_room').emit('order:new', eventPayload);
    }

    logger.info('ORDER', 'Created verified print order', {
      orderId,
      tokenNumber,
      businessDate,
      totalDocuments: verifiedDocuments.length,
      totalPages: priceCalculation.totalPages,
      grandTotal: priceCalculation.grandTotal,
    });

    return res.status(201).json({
      success: true,
      order: createdOrder,
      tokenNumber,
      trackingToken,
      orderId,
      estimatedAmount: priceCalculation.grandTotal,
      estimatedWaitRange: waitEstimate.formattedRange,
      totalDocuments: verifiedDocuments.length,
      totalPages: priceCalculation.totalPages,
      totalPhysicalSheets: priceCalculation.totalPhysicalSheets,
      totalCopies: priceCalculation.totalCopies,
      documentBreakdowns: priceCalculation.documentBreakdowns,
      customerName: finalCustomerName,
      message: 'Congrats! Thank you! Your print request has been sent.',
    });
  } catch (err) {
    logger.error('ORDER', 'Create order error', { error: err.message });
    return res.status(500).json({ success: false, message: err.message || 'Failed to submit order.' });
  }
}

// 2. Customer Live Order Tracking
async function getOrderByTrackingToken(req, res) {
  try {
    const { trackingToken } = req.params;

    const orderRes = await db.query(
      `
      SELECT o.*,
             p.name AS printer_name, p.model AS printer_model,
             (SELECT json_agg(od.*) FROM order_documents od WHERE od.order_id = o.id) AS documents,
             (SELECT json_agg(h.* ORDER BY h.created_at ASC) FROM order_status_history h WHERE h.order_id = o.id) AS history
      FROM orders o
      LEFT JOIN printers p ON o.printer_id = p.id
      WHERE o.tracking_token = $1
    `,
      [trackingToken]
    );

    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order tracking token not found.' });
    }

    const order = orderRes.rows[0];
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
    logger.error('ORDER', 'Tracking lookup error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to retrieve order status.' });
  }
}

// 3. Owner Dashboard Orders List + Authoritative Today Summary
async function getOrders(req, res) {
  try {
    const { status, search, date, sortBy = 'newest', page = 1, limit = 50 } = req.query;

    const conditions = [];
    const params = [];
    let paramIndex = 1;

    if (status && status !== 'all') {
      conditions.push(`o.status = $${paramIndex++}`);
      params.push(status);
    }

    if (search && search.trim()) {
      const rawSearch = search.trim().toLowerCase();
      const searchTerm = `%${rawSearch}%`;
      const cleanSearch = rawSearch.replace(/[^a-z0-9]/g, '');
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

    const todayStr = getShopDateString();
    if (date && date.trim() && date !== 'all') {
      conditions.push(`o.business_date = $${paramIndex++}`);
      params.push(date.trim());
    } else if (!date) {
      conditions.push(`(o.business_date = $${paramIndex++} OR o.created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours')`);
      params.push(todayStr);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderDirection = sortBy === 'oldest' ? 'ASC' : 'DESC';
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
    const offset = (pageNum - 1) * limitNum;

    const countRes = await db.query(`SELECT COUNT(*) FROM orders o ${whereClause}`, params);
    const totalCount = parseInt(countRes.rows[0].count, 10);

    const ordersRes = await db.query(
      `
      SELECT o.*,
             p.name AS printer_name, p.windows_printer_name,
             (SELECT json_agg(od.*) FROM order_documents od WHERE od.order_id = o.id) AS documents,
             (SELECT json_agg(pj.*) FROM print_jobs pj WHERE pj.order_id = o.id) AS print_jobs
      FROM orders o
      LEFT JOIN printers p ON o.printer_id = p.id
      ${whereClause}
      ORDER BY o.created_at ${orderDirection}
      LIMIT $${paramIndex++} OFFSET $${paramIndex++}
    `,
      [...params, limitNum, offset]
    );

    const summary = await socketHandler.getAuthoritativeTodaySummary(todayStr);

    return res.json({
      success: true,
      orders: ordersRes.rows,
      pagination: {
        page: pageNum,
        limit: limitNum,
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / limitNum)),
      },
      summary,
    });
  } catch (err) {
    logger.error('ORDER', 'Get orders error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to retrieve orders.' });
  }
}

async function resolveAndValidateTargetPrinter(printerId) {
  let targetPrinterId = printerId;
  if (!targetPrinterId) {
    const defRes = await db.query(
      'SELECT id FROM printers WHERE is_default = TRUE AND is_enabled = TRUE AND is_online = TRUE LIMIT 1'
    );
    if (defRes.rows.length > 0) {
      targetPrinterId = defRes.rows[0].id;
    } else {
      const anyRes = await db.query(
        'SELECT id FROM printers WHERE is_enabled = TRUE AND is_online = TRUE LIMIT 1'
      );
      if (anyRes.rows.length > 0) {
        targetPrinterId = anyRes.rows[0].id;
      } else {
        throw Object.assign(
          new Error('No online printers found. Please pair your Windows PC and connect an online printer first.'),
          { status: 400 }
        );
      }
    }
  }

  const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [targetPrinterId]);
  if (printerRes.rows.length === 0) {
    throw Object.assign(new Error('Selected printer not found.'), { status: 404 });
  }
  const printer = printerRes.rows[0];

  if (!printer.is_enabled) {
    throw Object.assign(
      new Error(`Printer "${printer.name}" is disabled. Please enable it or choose another printer.`),
      { status: 400 }
    );
  }

  if (!printer.is_online || printer.status === 'disconnected') {
    throw Object.assign(
      new Error(`Printer "${printer.name}" is currently offline/disconnected. Please select an online printer.`),
      { status: 400 }
    );
  }

  const ioHub = socketHandler;
  if (ioHub.getIO() && !ioHub.isAgentOnline(printer.agent_id)) {
    throw Object.assign(
      new Error(`Windows Printer Agent for "${printer.name}" is offline. Ensure the shop PC agent is running and connected.`),
      { status: 400 }
    );
  }

  return printer;
}

// 4. Accept Order (Dispatches real physical print jobs)
async function acceptOrder(req, res) {
  try {
    const { id } = req.params;
    const { printerId, docPrinterMap } = req.body || {};

    const printer = await resolveAndValidateTargetPrinter(printerId);

    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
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

    const prevStatus = order.status;

    await db.query(
      `
      UPDATE orders
      SET status = 'accepted', printer_id = $2, rejection_reason = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `,
      [id, printer.id]
    );

    await db.query(
      `
      INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, printer_id, remarks)
      VALUES ($1, $2, 'accepted', 'owner', $3, 'Order approved by owner and dispatched to physical printer queue')
    `,
      [id, prevStatus, printer.id]
    );

    const ioHub = socketHandler;
    await ioHub.notifyOrderStatusChange(id, 'accepted', {
      previousStatus: prevStatus,
      printerId: printer.id,
      printerName: printer.name,
      message: `Your order was accepted! Assigned to ${printer.name}. Printing starting shortly.`,
    });

    await queueService.enqueueOrderPrintJobs(id, printer.id, docPrinterMap || {});

    logger.info('ORDER', 'Order accepted and queued for physical print', {
      orderId: id,
      tokenNumber: order.token_number,
      printerId: printer.id,
    });

    return res.json({
      success: true,
      message: `Order #${order.token_number} approved and sent to "${printer.name}" queue.`,
    });
  } catch (err) {
    logger.error('ORDER', 'Accept order error', { orderId: req.params.id, error: err.message });
    return res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Failed to accept order.',
    });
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
    const prevStatus = order.status;

    await db.query(
      `
      UPDATE orders
      SET status = 'rejected', rejection_reason = $2, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `,
      [id, rejectionReason.trim()]
    );

    // Cancel any queued unprinted jobs for this order
    await db.query(
      "UPDATE print_jobs SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP WHERE order_id = $1 AND status IN ('queued', 'assigned')",
      [id]
    );

    await db.query(
      `
      INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, remarks)
      VALUES ($1, $2, 'rejected', 'owner', $3)
    `,
      [id, prevStatus, rejectionReason.trim()]
    );

    await db.query(
      `
      UPDATE daily_earnings
      SET rejected_orders = rejected_orders + 1,
          accepted_revenue = GREATEST(0, accepted_revenue - $2),
          updated_at = CURRENT_TIMESTAMP
      WHERE business_date = $1
    `,
      [order.business_date, order.total_estimated_price]
    );

    await socketHandler.notifyOrderStatusChange(id, 'rejected', {
      previousStatus: prevStatus,
      rejectionReason: rejectionReason.trim(),
      message: `Order was declined by shop: ${rejectionReason.trim()}`,
    });

    return res.json({
      success: true,
      message: `Order #${order.token_number} rejected. Customer has been notified.`,
    });
  } catch (err) {
    logger.error('ORDER', 'Reject order error', { orderId: req.params.id, error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to reject order.' });
  }
}

// 6. Re-accept Previously Rejected Order
async function reacceptOrder(req, res) {
  try {
    const { id } = req.params;
    const { printerId, docPrinterMap } = req.body || {};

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

    const printer = await resolveAndValidateTargetPrinter(printerId);

    await db.query(
      `
      UPDATE orders
      SET status = 'accepted', printer_id = $2, rejection_reason = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `,
      [id, printer.id]
    );

    await db.query(
      `
      INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, printer_id, remarks)
      VALUES ($1, 'rejected', 'accepted', 'owner', $2, 'Order was re-accepted by owner and routed to printer queue')
    `,
      [id, printer.id]
    );

    await db.query(
      `
      UPDATE daily_earnings
      SET rejected_orders = GREATEST(0, rejected_orders - 1),
          accepted_orders = accepted_orders + 1,
          accepted_revenue = accepted_revenue + $2,
          updated_at = CURRENT_TIMESTAMP
      WHERE business_date = $1
    `,
      [order.business_date, order.total_estimated_price]
    );

    await socketHandler.notifyOrderStatusChange(id, 'accepted', {
      previousStatus: 'rejected',
      printerId: printer.id,
      printerName: printer.name,
      message: `Great news! Your order was re-accepted and sent to ${printer.name}.`,
    });

    await queueService.enqueueOrderPrintJobs(id, printer.id, docPrinterMap || {});

    return res.json({
      success: true,
      message: `Order #${order.token_number} re-accepted and sent to physical printer queue.`,
    });
  } catch (err) {
    logger.error('ORDER', 'Re-accept order error', { orderId: req.params.id, error: err.message });
    return res.status(err.status || 500).json({ success: false, message: err.message || 'Failed to re-accept order.' });
  }
}

// 7. Mark Order Completed & Record Collected Revenue
async function markOrderCompleted(req, res) {
  try {
    const { id } = req.params;
    const { collectedAmount, paymentMethod = 'cash' } = req.body || {};

    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const order = orderRes.rows[0];
    if (order.status === 'completed') {
      return res.json({ success: true, message: `Order #${order.token_number} is already completed.` });
    }

    const prevStatus = order.status;
    const amountToCollect = parseFloat(collectedAmount) || parseFloat(order.total_estimated_price);

    await db.transaction(async (tx) => {
      await tx.query(
        `
        UPDATE orders
        SET status = 'completed', total_collected_price = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `,
        [id, amountToCollect]
      );

      await tx.query(
        `
        INSERT INTO payments (order_id, amount, payment_method, payment_status)
        VALUES ($1, $2, $3, 'completed')
      `,
        [id, amountToCollect, paymentMethod]
      );

      await tx.query(
        `
        INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, remarks)
        VALUES ($1, $2, 'completed', 'owner', $3)
      `,
        [id, prevStatus, `Order marked completed. Payment of ₹${amountToCollect} collected via ${paymentMethod}`]
      );

      const orderPages = parseInt(order.total_pages, 10) || 1;
      const orderCopies = parseInt(order.total_copies, 10) || 1;

      await tx.query(
        `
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
      `,
        [order.business_date, amountToCollect, orderPages, orderCopies]
      );
    });

    let currentShopName = 'Yash Xerox';
    try {
      const sRes = await db.query('SELECT shop_name FROM shop_settings LIMIT 1');
      if (sRes.rows.length > 0 && sRes.rows[0].shop_name) {
        currentShopName = sRes.rows[0].shop_name;
      }
    } catch (e) {}

    await socketHandler.notifyOrderStatusChange(id, 'completed', {
      previousStatus: prevStatus,
      message: `Order completed! Thank you for choosing ${currentShopName}.`,
    });

    await cleanupService.scheduleOrderDocumentExpiry(id, 5);

    return res.json({
      success: true,
      message: `Order #${order.token_number} marked completed and payment of ₹${amountToCollect} recorded!`,
    });
  } catch (err) {
    logger.error('ORDER', 'Mark completed error', { orderId: req.params.id, error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to mark order completed.' });
  }
}

async function markOrderReady(req, res) {
  return markOrderCompleted(req, res);
}

// 9. Protected Document Download Endpoint (Streams Real Bytes from Persistent Storage)
async function downloadDocument(req, res) {
  try {
    const { docId } = req.params;
    const docRes = await db.query('SELECT * FROM order_documents WHERE id = $1', [docId]);

    let doc = docRes.rows[0];
    if (!doc) {
      // Also allow lookup in uploaded_documents for owner preview before/during order
      const upRes = await db.query('SELECT * FROM uploaded_documents WHERE id = $1', [docId]);
      doc = upRes.rows[0];
    }

    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }

    const storageKey = doc.storage_key || doc.stored_filename;
    const provider = doc.storage_provider || storageService.getProviderName();

    let streamObj = null;
    try {
      streamObj = await storageService.getObjectStream(storageKey, provider);
    } catch (storageErr) {
      if (doc.file_path && fs.existsSync(doc.file_path) && fs.statSync(doc.file_path).isFile()) {
        const stat = fs.statSync(doc.file_path);
        streamObj = {
          stream: fs.createReadStream(doc.file_path),
          contentLength: stat.size,
          contentType: doc.mime_type || 'application/pdf',
        };
      } else if (doc.stored_filename) {
        const legacyPath = path.join(storageService.UPLOAD_ROOT, doc.stored_filename);
        if (fs.existsSync(legacyPath) && fs.statSync(legacyPath).isFile()) {
          const stat = fs.statSync(legacyPath);
          streamObj = {
            stream: fs.createReadStream(legacyPath),
            contentLength: stat.size,
            contentType: doc.mime_type || 'application/pdf',
          };
        }
      }
    }

    if (!streamObj || !streamObj.stream) {
      return res.status(404).json({ success: false, message: 'Document file not found in persistent storage.' });
    }

    const downloadName = doc.is_normalized
      ? `${path.basename(doc.original_name || 'document', path.extname(doc.original_name || ''))}.pdf`
      : doc.original_name || 'document.pdf';

    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(downloadName)}"`);
    res.setHeader('Content-Type', streamObj.contentType || doc.mime_type || 'application/pdf');
    if (streamObj.contentLength) {
      res.setHeader('Content-Length', streamObj.contentLength);
    }
    if (doc.sha256_checksum) {
      res.setHeader('X-Content-SHA256', doc.sha256_checksum);
    }

    streamObj.stream.on('error', (streamErr) => {
      logger.error('DOWNLOAD', 'File stream error during download', { docId, error: streamErr.message });
      if (!res.headersSent) {
        res.status(500).json({ success: false, message: 'Error streaming file.' });
      }
    });
    streamObj.stream.pipe(res);
  } catch (err) {
    logger.error('DOWNLOAD', 'Download document error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to download document.' });
  }
}

// 10. Destructive Action: DELETE ALL ORDER RECORDS
async function deleteOperationalHistory(req, res) {
  try {
    const { password, confirmationText, filterType = 'all', startDate, endDate } = req.body;
    const ownerId = req.owner.id;

    if (confirmationText !== 'DELETE ALL') {
      return res.status(400).json({
        success: false,
        message: 'Security validation failed: You must type "DELETE ALL" to confirm this operation.',
      });
    }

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
    let deletedCount = 0;
    await db.transaction(async (tx) => {
      const toDeleteRes = await tx.query(`SELECT id FROM orders ${whereClause}`, params);
      deletedCount = toDeleteRes.rows.length;

      if (deletedCount > 0) {
        await tx.query(`DELETE FROM orders ${whereClause}`, params);
        await tx.query(
          `INSERT INTO audit_logs (user_id, action, target_type, details)
           VALUES ($1, 'DELETE_OPERATIONAL_HISTORY', 'orders', $2)`,
          [ownerId, `Deleted ${deletedCount} order records. Financial daily_earnings preserved.`]
        );
      }
    });

    if (socketHandler.getIO()) {
      const summary = await socketHandler.getAuthoritativeTodaySummary();
      socketHandler.notifyOwner('orders:summary_sync', { summary });
    }

    return res.json({
      success: true,
      deletedCount,
      message: `Successfully purged ${deletedCount} operational order records. Daily financial earnings remain intact.`,
    });
  } catch (err) {
    logger.error('ORDER', 'Delete operational history error', { error: err.message });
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
      conditions.push(`o.status = $${paramIndex++}`);
      params.push(status);
    }
    if (startDate && endDate) {
      conditions.push(`o.business_date >= $${paramIndex++} AND o.business_date <= $${paramIndex++}`);
      params.push(startDate, endDate);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const ordersRes = await db.query(
      `
      SELECT o.token_number, o.business_date, o.customer_name, o.customer_phone,
             o.status, o.total_documents, o.total_pages, o.total_copies,
             o.total_estimated_price, o.total_collected_price, p.name AS printer_name,
             o.created_at
      FROM orders o
      LEFT JOIN printers p ON o.printer_id = p.id
      ${whereClause}
      ORDER BY o.created_at DESC
    `,
      params
    );

    const headers = [
      'Token Number',
      'Date',
      'Customer Name',
      'Phone',
      'Status',
      'Documents',
      'Pages',
      'Copies',
      'Estimated Price (INR)',
      'Collected Price (INR)',
      'Printer',
      'Time',
    ];

    const rows = ordersRes.rows.map((o) => [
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

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="YashXerox-Orders-${Date.now()}.csv"`);
    return res.send(csvContent);
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to export CSV.' });
  }
}

// 12. Resume Remaining Incomplete Files for an Order
async function resumeOrderPrinting(req, res) {
  try {
    const { id } = req.params;
    const { printerId } = req.body || {};

    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
    if (orderRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }
    const order = orderRes.rows[0];
    const printer = await resolveAndValidateTargetPrinter(printerId || order.printer_id);

    const incompleteDocs = await db.query(
      "SELECT id FROM order_documents WHERE order_id = $1 AND status != 'completed'",
      [id]
    );

    if (incompleteDocs.rows.length === 0) {
      return res.json({ success: true, message: 'All documents in this order are already printed.' });
    }

    const prevStatus = order.status;
    await db.query(
      "UPDATE orders SET status = 'printing', printer_id = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [id, printer.id]
    );

    for (const doc of incompleteDocs.rows) {
      const jobRes = await db.query('SELECT id FROM print_jobs WHERE order_document_id = $1', [
        doc.id,
      ]);
      if (jobRes.rows.length > 0) {
        await queueService.retryPrintJob(jobRes.rows[0].id, printer.id);
      } else {
        const newJobId = 'job_' + crypto.randomUUID();
        await db.query(
          `INSERT INTO print_jobs (id, idempotency_key, order_id, order_document_id, printer_id, agent_id, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'queued')`,
          [newJobId, `${id}:${doc.id}:resume_${Date.now()}`, id, doc.id, printer.id, printer.agent_id]
        );
        await db.query(
          `INSERT INTO printer_job_queue (printer_id, print_job_id, queue_order, status)
           VALUES ($1, $2, 999, 'waiting')`,
          [printer.id, newJobId]
        );
      }
    }

    await queueService.dispatchNextJobForPrinter(printer.id);
    await socketHandler.notifyOrderStatusChange(id, 'printing', {
      previousStatus: prevStatus,
      printerId: printer.id,
      printerName: printer.name,
    });

    return res.json({
      success: true,
      message: `Resuming print execution for ${incompleteDocs.rows.length} remaining document(s) on "${printer.name}".`,
    });
  } catch (err) {
    logger.error('ORDER', 'Resume order printing error', { orderId: req.params.id, error: err.message });
    return res.status(err.status || 500).json({ success: false, message: err.message || 'Failed to resume printing.' });
  }
}

// 13. Monitor & Manage Failed Print Jobs
async function getFailedPrintJobs(req, res) {
  try {
    const jobsRes = await db.query(`
      SELECT pj.*, od.original_name, o.token_number, o.customer_name, p.name AS printer_name
      FROM print_jobs pj
      JOIN order_documents od ON pj.order_document_id = od.id
      JOIN orders o ON pj.order_id = o.id
      LEFT JOIN printers p ON pj.printer_id = p.id
      WHERE pj.status = 'failed'
      ORDER BY pj.created_at DESC
      LIMIT 50
    `);
    return res.json({ success: true, jobs: jobsRes.rows });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to retrieve failed print jobs.' });
  }
}

async function retryFailedPrintJob(req, res) {
  try {
    const { jobId } = req.params;
    const { printerId } = req.body || {};
    await queueService.retryPrintJob(jobId, printerId || null);
    return res.json({ success: true, message: 'Print job re-queued for printing.' });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || 'Failed to retry job.' });
  }
}

async function cancelFailedPrintJob(req, res) {
  try {
    const { jobId } = req.params;
    await queueService.cancelPrintJob(jobId);
    return res.json({ success: true, message: 'Print job cancelled.' });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || 'Failed to cancel job.' });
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
  getFailedPrintJobs,
  retryFailedPrintJob,
  cancelFailedPrintJob,
};
