const db = require('../database/db');

// 1. Get all services
async function getServices(req, res) {
  try {
    const servicesRes = await db.query('SELECT * FROM services ORDER BY id ASC');
    return res.json({ success: true, services: servicesRes.rows });
  } catch (err) {
    console.error('Get Services Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve services.' });
  }
}

// Helper: Broadcast updated services list to all clients
async function broadcastServices() {
  try {
    const io = require('../sockets/socketHandler').getIO();
    if (io) {
      const allServices = await db.query('SELECT * FROM services ORDER BY id ASC');
      io.emit('services:updated', allServices.rows);
    }
  } catch (e) {
    console.warn('Socket broadcast services error:', e.message);
  }
}

// 2. Update service (price, enabled, etc.)
async function updateService(req, res) {
  try {
    const { id } = req.params;
    const { name, pricePerUnit, isEnabled, isDefault, minQuantity, unitType } = req.body;

    await db.query(`
      UPDATE services
      SET name = COALESCE($2, name),
          price_per_unit = COALESCE($3, price_per_unit),
          is_enabled = COALESCE($4, is_enabled),
          is_default = COALESCE($5, is_default),
          min_quantity = COALESCE($6, min_quantity),
          unit_type = COALESCE($7, unit_type),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id, name, pricePerUnit !== undefined ? parseFloat(pricePerUnit) : null, isEnabled, isDefault, minQuantity, unitType]);

    const updatedRes = await db.query('SELECT * FROM services WHERE id = $1', [id]);
    await broadcastServices();

    return res.json({
      success: true,
      service: updatedRes.rows[0],
      message: 'Service updated successfully.',
    });
  } catch (err) {
    console.error('Update Service Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update service.' });
  }
}

// 3. Add custom service
async function createService(req, res) {
  try {
    const { name, code, category, pricePerUnit, unitType, isEnabled, minQuantity } = req.body;

    if (!name || pricePerUnit === undefined) {
      return res.status(400).json({ success: false, message: 'Name and price are required.' });
    }

    const serviceCode = code || name.toLowerCase().replace(/[^a-z0-9]/g, '_');

    const insertRes = await db.query(`
      INSERT INTO services (name, code, category, price_per_unit, unit_type, is_enabled, min_quantity)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `, [
      name.trim(),
      serviceCode,
      category || 'other',
      parseFloat(pricePerUnit),
      unitType || 'item',
      isEnabled !== undefined ? isEnabled : true,
      parseInt(minQuantity, 10) || 1
    ]);

    await broadcastServices();

    return res.status(201).json({
      success: true,
      service: insertRes.rows[0],
      message: 'New service created.',
    });
  } catch (err) {
    console.error('Create Service Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to create service.' });
  }
}

// 4. Delete service
async function deleteService(req, res) {
  try {
    const { id } = req.params;
    await db.query('DELETE FROM services WHERE id = $1', [id]);
    await broadcastServices();
    return res.json({ success: true, message: 'Service deleted.' });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to delete service.' });
  }
}

// 5. Get Shop Settings
async function getSettings(req, res) {
  try {
    const settingsRes = await db.query('SELECT * FROM shop_settings LIMIT 1');
    if (settingsRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Settings not found.' });
    }
    return res.json({ success: true, settings: settingsRes.rows[0] });
  } catch (err) {
    console.error('Get Settings Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve shop settings.' });
  }
}

// Helper to parse settings body supporting both camelCase and snake_case
function parseSettingsPayload(data = {}) {
  const isOpen = data.is_open !== undefined ? data.is_open : (data.isOpen !== undefined ? data.isOpen : null);
  
  const rawShopName = data.shop_name !== undefined ? data.shop_name : data.shopName;
  const shopName = (rawShopName !== undefined && rawShopName !== null && String(rawShopName).trim() !== '') 
    ? String(rawShopName).trim() 
    : null;

  const rawTagline = data.tagline;
  const tagline = (rawTagline !== undefined && rawTagline !== null) ? String(rawTagline).trim() : null;

  const rawPhone = data.contact_phone !== undefined ? data.contact_phone : data.contactPhone;
  const contactPhone = (rawPhone !== undefined && rawPhone !== null) ? String(rawPhone).trim() : null;

  const rawAddress = data.contact_address !== undefined ? data.contact_address : data.contactAddress;
  const contactAddress = (rawAddress !== undefined && rawAddress !== null) ? String(rawAddress).trim() : null;

  const rawHours = data.business_hours !== undefined ? data.business_hours : data.businessHours;
  const businessHours = (rawHours !== undefined && rawHours !== null) ? String(rawHours).trim() : null;

  const rawMaxUpload = data.max_upload_size_mb !== undefined ? data.max_upload_size_mb : data.maxUploadSizeMb;
  const maxUploadSizeMb = (rawMaxUpload !== undefined && rawMaxUpload !== null && !isNaN(parseInt(rawMaxUpload, 10))) 
    ? parseInt(rawMaxUpload, 10) 
    : null;

  const rawRetention = data.document_retention_days !== undefined ? data.document_retention_days : data.documentRetentionDays;
  const documentRetentionDays = (rawRetention !== undefined && rawRetention !== null && !isNaN(parseInt(rawRetention, 10))) 
    ? parseInt(rawRetention, 10) 
    : null;

  const rawAnnouncement = data.announcement;
  const announcement = (rawAnnouncement !== undefined && rawAnnouncement !== null) ? String(rawAnnouncement).trim() : null;

  return {
    isOpen,
    shopName,
    tagline,
    contactPhone,
    contactAddress,
    businessHours,
    maxUploadSizeMb,
    documentRetentionDays,
    announcement,
  };
}

// 6. Update Shop Settings
async function updateSettings(req, res) {
  try {
    const p = parseSettingsPayload(req.body);

    await db.query(`
      INSERT INTO shop_settings (id, is_open, shop_name, tagline, contact_phone, contact_address, business_hours, max_upload_size_mb, document_retention_days, announcement)
      VALUES (1, COALESCE($1, true), COALESCE($2, 'Yash Xerox'), COALESCE($3, 'Your documents, ready to print.'), COALESCE($4, '+91 98765 43210'), COALESCE($5, 'Shop 4, College Road'), COALESCE($6, '8:00 AM - 9:00 PM'), COALESCE($7, 1024), COALESCE($8, 7), $9)
      ON CONFLICT (id) DO UPDATE
      SET is_open = COALESCE($1, shop_settings.is_open),
          shop_name = COALESCE($2, shop_settings.shop_name),
          tagline = COALESCE($3, shop_settings.tagline),
          contact_phone = COALESCE($4, shop_settings.contact_phone),
          contact_address = COALESCE($5, shop_settings.contact_address),
          business_hours = COALESCE($6, shop_settings.business_hours),
          max_upload_size_mb = COALESCE($7, shop_settings.max_upload_size_mb),
          document_retention_days = COALESCE($8, shop_settings.document_retention_days),
          announcement = COALESCE($9, shop_settings.announcement),
          updated_at = CURRENT_TIMESTAMP
    `, [p.isOpen, p.shopName, p.tagline, p.contactPhone, p.contactAddress, p.businessHours, p.maxUploadSizeMb, p.documentRetentionDays, p.announcement]);

    const updatedRes = await db.query('SELECT * FROM shop_settings WHERE id = 1');
    const updatedSettings = updatedRes.rows[0];

    // Broadcast updated settings to all clients (customer home & owner dashboard)
    try {
      const io = require('../sockets/socketHandler').getIO();
      if (io) {
        io.emit('shop_settings:updated', updatedSettings);
      }
    } catch (e) {
      console.warn('Socket broadcast warning:', e.message);
    }

    return res.json({
      success: true,
      settings: updatedSettings,
      message: 'Shop settings updated successfully.',
    });
  } catch (err) {
    console.error('Update Settings Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update shop settings.' });
  }
}

// 7. Bulk Update Services & Settings (All-in-one Save)
async function bulkUpdateServicesAndSettings(req, res) {
  try {
    const { services, settings } = req.body;

    await db.transaction(async (tx) => {
      // 1. Update Services
      if (Array.isArray(services)) {
        for (const s of services) {
          if (s.id && s.price_per_unit !== undefined) {
            await tx.query(`
              UPDATE services
              SET price_per_unit = $2,
                  is_enabled = COALESCE($3, is_enabled),
                  name = COALESCE($4, name),
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $1
            `, [s.id, parseFloat(s.price_per_unit), s.is_enabled, s.name]);
          }
        }
      }

      // 2. Update Settings
      if (settings && typeof settings === 'object') {
        const p = parseSettingsPayload(settings);
        await tx.query(`
          INSERT INTO shop_settings (id, is_open, shop_name, tagline, contact_phone, contact_address, business_hours, max_upload_size_mb, document_retention_days, announcement)
          VALUES (1, COALESCE($1, true), COALESCE($2, 'Yash Xerox'), COALESCE($3, 'Your documents, ready to print.'), COALESCE($4, '+91 98765 43210'), COALESCE($5, 'Shop 4, College Road'), COALESCE($6, '8:00 AM - 9:00 PM'), COALESCE($7, 1024), COALESCE($8, 7), $9)
          ON CONFLICT (id) DO UPDATE
          SET is_open = COALESCE($1, shop_settings.is_open),
              shop_name = COALESCE($2, shop_settings.shop_name),
              tagline = COALESCE($3, shop_settings.tagline),
              contact_phone = COALESCE($4, shop_settings.contact_phone),
              contact_address = COALESCE($5, shop_settings.contact_address),
              business_hours = COALESCE($6, shop_settings.business_hours),
              max_upload_size_mb = COALESCE($7, shop_settings.max_upload_size_mb),
              document_retention_days = COALESCE($8, shop_settings.document_retention_days),
              announcement = COALESCE($9, shop_settings.announcement),
              updated_at = CURRENT_TIMESTAMP
        `, [p.isOpen, p.shopName, p.tagline, p.contactPhone, p.contactAddress, p.businessHours, p.maxUploadSizeMb, p.documentRetentionDays, p.announcement]);
      }
    });

    await broadcastServices();

    const allSettings = await db.query('SELECT * FROM shop_settings WHERE id = 1');
    const updatedSettings = allSettings.rows[0];

    try {
      const io = require('../sockets/socketHandler').getIO();
      if (io && updatedSettings) {
        io.emit('shop_settings:updated', updatedSettings);
      }
    } catch (e) {}

    const allServices = await db.query('SELECT * FROM services ORDER BY id ASC');

    return res.json({
      success: true,
      services: allServices.rows,
      settings: updatedSettings,
      message: 'All services, rates, and shop settings saved successfully!',
    });
  } catch (err) {
    console.error('Bulk Update Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to save services and settings.' });
  }
}

module.exports = {
  getServices,
  updateService,
  createService,
  deleteService,
  getSettings,
  updateSettings,
  bulkUpdateServicesAndSettings,
};
