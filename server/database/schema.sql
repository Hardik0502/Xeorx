-- Yash Xerox Production Database Schema (PostgreSQL compatible)

CREATE TABLE IF NOT EXISTS owners (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL DEFAULT 'Yash Xerox Owner',
  email VARCHAR(150) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email VARCHAR(150),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  id VARCHAR(64) PRIMARY KEY, -- UUID or custom secure ID
  token_number VARCHAR(20) NOT NULL, -- e.g. YX-1
  business_date VARCHAR(10) NOT NULL, -- e.g. 2026-11-16
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name VARCHAR(100) NOT NULL,
  customer_phone VARCHAR(20) NOT NULL,
  customer_email VARCHAR(150),
  status VARCHAR(30) NOT NULL DEFAULT 'pending', -- pending, accepted, rejected, printing, ready, completed, cancelled
  printer_id INTEGER,
  total_documents INTEGER NOT NULL DEFAULT 1,
  total_pages INTEGER NOT NULL DEFAULT 0,
  total_copies INTEGER NOT NULL DEFAULT 1,
  total_estimated_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  total_collected_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  rejection_reason TEXT,
  estimated_wait_minutes INTEGER DEFAULT 5,
  tracking_token VARCHAR(64) UNIQUE NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_orders_business_date ON orders(business_date);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_tracking_token ON orders(tracking_token);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at);

CREATE TABLE IF NOT EXISTS uploaded_documents (
  id VARCHAR(64) PRIMARY KEY,
  original_name VARCHAR(255) NOT NULL,
  stored_filename VARCHAR(255) NOT NULL,
  storage_provider VARCHAR(30) NOT NULL DEFAULT 'local',
  storage_key TEXT NOT NULL,
  raw_storage_key TEXT,
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  sha256_checksum VARCHAR(64),
  mime_type VARCHAR(150) NOT NULL,
  page_count INTEGER,
  is_normalized BOOLEAN NOT NULL DEFAULT FALSE,
  processing_status VARCHAR(30) NOT NULL DEFAULT 'uploading', -- uploading, uploaded, processing, ready, failed, expired
  error_message TEXT,
  upload_id VARCHAR(128),
  total_chunks INTEGER DEFAULT 1,
  expires_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_uploaded_documents_status ON uploaded_documents(processing_status);
CREATE INDEX IF NOT EXISTS idx_uploaded_documents_expires_at ON uploaded_documents(expires_at);

CREATE TABLE IF NOT EXISTS order_documents (
  id VARCHAR(64) PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  uploaded_document_id VARCHAR(64) REFERENCES uploaded_documents(id) ON DELETE SET NULL,
  original_name VARCHAR(255) NOT NULL,
  stored_filename VARCHAR(255) NOT NULL,
  file_path TEXT NOT NULL,
  storage_provider VARCHAR(30) NOT NULL DEFAULT 'local',
  storage_key TEXT,
  sha256_checksum VARCHAR(64),
  file_size_bytes BIGINT NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  page_count INTEGER NOT NULL DEFAULT 1,
  upload_status VARCHAR(30) NOT NULL DEFAULT 'completed', -- uploading, processing, completed, error
  print_settings TEXT NOT NULL DEFAULT '{}', -- JSON string containing colour, sides, paper_size, custom_size, copies, page_selection, services
  status VARCHAR(30) NOT NULL DEFAULT 'pending', -- pending, spooling, downloading, printing, completed, failed, cancelled
  error_message TEXT,
  expires_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_order_documents_order_id ON order_documents(order_id);

CREATE TABLE IF NOT EXISTS order_items (
  id SERIAL PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  service_id INTEGER,
  service_name VARCHAR(100) NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  total_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  metadata TEXT DEFAULT '{}',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS services (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  code VARCHAR(50) UNIQUE NOT NULL,
  category VARCHAR(50) NOT NULL DEFAULT 'print', -- print, binding, lamination, other
  price_per_unit NUMERIC(10, 2) NOT NULL DEFAULT 1.00,
  unit_type VARCHAR(20) NOT NULL DEFAULT 'page', -- page, sheet, item
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  min_quantity INTEGER NOT NULL DEFAULT 1,
  metadata TEXT DEFAULT '{}',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS pricing_rules (
  id SERIAL PRIMARY KEY,
  service_code VARCHAR(50) NOT NULL,
  paper_size VARCHAR(20) NOT NULL DEFAULT 'A4', -- A4, A3, A5, Legal, Letter, Custom
  color_mode VARCHAR(20) NOT NULL DEFAULT 'bw', -- bw, colour
  duplex_mode VARCHAR(20) NOT NULL DEFAULT 'single', -- single, double
  price_per_page NUMERIC(10, 2) NOT NULL DEFAULT 1.00,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount NUMERIC(10, 2) NOT NULL,
  payment_method VARCHAR(30) NOT NULL DEFAULT 'cash', -- cash, upi, card
  payment_status VARCHAR(30) NOT NULL DEFAULT 'completed', -- pending, completed, refunded
  collected_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS daily_earnings (
  id SERIAL PRIMARY KEY,
  business_date VARCHAR(10) UNIQUE NOT NULL, -- e.g. 2026-11-16
  total_orders INTEGER NOT NULL DEFAULT 0,
  accepted_orders INTEGER NOT NULL DEFAULT 0,
  completed_orders INTEGER NOT NULL DEFAULT 0,
  rejected_orders INTEGER NOT NULL DEFAULT 0,
  accepted_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  completed_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  collected_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  outstanding_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  refunded_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  pages_printed INTEGER NOT NULL DEFAULT 0,
  copies_printed INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_daily_earnings_date ON daily_earnings(business_date);

CREATE TABLE IF NOT EXISTS printer_agents (
  id SERIAL PRIMARY KEY,
  agent_name VARCHAR(100) NOT NULL DEFAULT 'Windows Print Host',
  machine_name VARCHAR(150),
  pairing_token VARCHAR(100) UNIQUE NOT NULL,
  is_paired BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
  agent_version VARCHAR(32),
  os_info VARCHAR(150),
  last_ip VARCHAR(64),
  installed_printers_json TEXT DEFAULT '[]',
  last_heartbeat_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS printers (
  id SERIAL PRIMARY KEY,
  agent_id INTEGER REFERENCES printer_agents(id) ON DELETE SET NULL,
  name VARCHAR(100) NOT NULL,
  model VARCHAR(100) DEFAULT 'Standard Printer',
  connection_type VARCHAR(30) NOT NULL DEFAULT 'windows_driver', -- usb, wifi, lan, windows_driver
  windows_printer_name VARCHAR(150) NOT NULL,
  driver_name VARCHAR(150),
  port_name VARCHAR(150),
  status VARCHAR(30) NOT NULL DEFAULT 'idle', -- connected, disconnected, busy, idle, error
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_default_bw BOOLEAN NOT NULL DEFAULT FALSE,
  is_default_colour BOOLEAN NOT NULL DEFAULT FALSE,
  role VARCHAR(30) NOT NULL DEFAULT 'both', -- bw, colour, both, special_size
  supported_sizes TEXT DEFAULT '["A4","A3","Legal","A5"]',
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_online BOOLEAN NOT NULL DEFAULT TRUE,
  ppm_speed INTEGER NOT NULL DEFAULT 20, -- pages per minute
  capabilities TEXT DEFAULT '{"bw":true,"colour":true,"duplex":true,"sizes":["A4","A3","A5","Legal","Letter"]}',
  last_error TEXT,
  total_jobs_completed INTEGER NOT NULL DEFAULT 0,
  total_jobs_failed INTEGER NOT NULL DEFAULT 0,
  last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS print_jobs (
  id VARCHAR(64) PRIMARY KEY,
  idempotency_key VARCHAR(128) UNIQUE,
  order_id VARCHAR(64) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_document_id VARCHAR(64) REFERENCES order_documents(id) ON DELETE CASCADE,
  printer_id INTEGER REFERENCES printers(id) ON DELETE SET NULL,
  agent_id INTEGER REFERENCES printer_agents(id) ON DELETE SET NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'queued', -- queued, assigned, downloading, spooling, printing, completed, failed, cancelled
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  spooler_job_id VARCHAR(100),
  assigned_at TIMESTAMP WITH TIME ZONE,
  downloading_at TIMESTAMP WITH TIME ZONE,
  printing_at TIMESTAMP WITH TIME ZONE,
  started_at TIMESTAMP WITH TIME ZONE,
  completed_at TIMESTAMP WITH TIME ZONE,
  cancelled_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_print_jobs_printer_id ON print_jobs(printer_id);
CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON print_jobs(status);

CREATE TABLE IF NOT EXISTS printer_job_queue (
  id SERIAL PRIMARY KEY,
  printer_id INTEGER NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  print_job_id VARCHAR(64) NOT NULL REFERENCES print_jobs(id) ON DELETE CASCADE,
  queue_order INTEGER NOT NULL DEFAULT 1,
  status VARCHAR(30) NOT NULL DEFAULT 'waiting', -- waiting, processing, completed, failed
  locked_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS order_status_history (
  id SERIAL PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  previous_status VARCHAR(30),
  new_status VARCHAR(30) NOT NULL,
  action_by VARCHAR(50) NOT NULL DEFAULT 'owner', -- customer, owner, agent, system
  printer_id INTEGER,
  remarks TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_status_history_order_id ON order_status_history(order_id);

CREATE TABLE IF NOT EXISTS device_pairing (
  id SERIAL PRIMARY KEY,
  pairing_code VARCHAR(12) UNIQUE NOT NULL,
  expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
  is_used BOOLEAN NOT NULL DEFAULT FALSE,
  agent_id INTEGER REFERENCES printer_agents(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS shop_settings (
  id SERIAL PRIMARY KEY,
  is_open BOOLEAN NOT NULL DEFAULT TRUE,
  shop_name VARCHAR(100) NOT NULL DEFAULT 'Yash Xerox',
  tagline VARCHAR(200) NOT NULL DEFAULT 'Your documents, ready to print.',
  contact_phone VARCHAR(20) NOT NULL DEFAULT '+91 98765 43210',
  contact_address VARCHAR(255) NOT NULL DEFAULT 'Shop 4, Near City College, Main Road',
  business_hours VARCHAR(100) NOT NULL DEFAULT '8:00 AM - 9:00 PM',
  max_upload_size_mb INTEGER NOT NULL DEFAULT 1024, -- 1GB support
  document_retention_days INTEGER NOT NULL DEFAULT 7,
  default_printer_ppm INTEGER NOT NULL DEFAULT 20,
  announcement TEXT DEFAULT 'Welcome to Yash Xerox! Fast & high quality document printing.',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS qr_settings (
  id SERIAL PRIMARY KEY,
  qr_destination_url VARCHAR(255) NOT NULL DEFAULT 'http://localhost:5173/',
  label VARCHAR(100) NOT NULL DEFAULT 'Permanent Shop QR Code',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER,
  action VARCHAR(100) NOT NULL,
  target_type VARCHAR(50),
  target_id VARCHAR(100),
  details TEXT,
  ip_address VARCHAR(50),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS daily_token_counters (
  business_date VARCHAR(10) PRIMARY KEY,
  last_number INTEGER NOT NULL DEFAULT 0
);
