# Yash Xerox — Complete Xerox Ordering, Multi-Printer Automation & Shop Management System

A production-grade, commercial digital Xerox and print shop management system. Customers scan a counter QR code, upload documents, select printing and finishing options, and receive a live daily token. The shop owner monitors incoming orders in real-time, selects connected physical printers, and approves orders. Upon clicking **ACCEPT**, approved documents automatically stream to the target physical printer's hardware spooler without manual downloading.

---

## Key Features

### Part A — Customer Website
- **Zero Registration Needed:** Mobile-first, single-page customer ordering flow.
- **Large File Pipeline:** Handles PDFs and images up to 1GB with chunked resumable uploads, client-side progress bars, and background `pdf-lib` page count calculation.
- **Granular Print Customization:**
  - Color mode: Black & White (₹1/pg default) vs Colour (₹10/pg default).
  - Sides: Single-sided vs Double-sided (Duplex).
  - Paper sizes: A4, A3, A5, Legal, Letter, Custom size (width, height, unit).
  - Copies: Plus/minus quantity counter.
  - Page selection: "All" or custom ranges (e.g., `1-5, 8, 10-15`).
  - Additional services: Lamination, Spiral binding, Book binding, Hard binding.
- **Transparent Price Breakdown:** Real-time formula breakdown independently validated by the server before order creation.
- **Daily Atomic Token System:** Formatted daily tokens (e.g., `YX-1`, `YX-2`) reset at midnight with transaction-level concurrency safety.
- **Live Real-time Tracking:** Live Socket.IO tracking updates for status transitions (`Pending` → `Accepted` → `Printing` → `Ready for Pickup` → `Completed`, or `Rejected` with reason).

### Part B — Owner Dashboard
- **Protected Access:** Route `/yashxerox-dashboard`.
  - Initial seed credentials: `yashxerox@yashxerox.com` / `Y@shXerox@90`.
  - Forced first-login password change security check.
  - Rate limiting, HTTP-only secure cookies, and bcrypt hashing.
- **Live Order Stream:** Audio notifications and immediate updates upon customer order creation.
- **Approval & Rejection:**
  - **Accept Order:** Prompts selection from active connected printers, dispatches directly to the physical spooler queue.
  - **Reject Order:** Requires an explanation reason shown live on the customer's tracking screen.
  - **Re-accept Order:** Re-opens previously rejected orders, preserving the original token and event history.
- **Delete Operational History:** Destructive action safeguard requiring typing `DELETE ALL` and re-authenticating with the owner password. Protects active print jobs and **preserves permanent daily earnings financial accounting**.
- **Earnings & Accounting:** Date-wise breakdown (accepted, completed, collected revenue, pages printed) with time filters and CSV export.
- **Services & Pricing:** Full control over per-page rates, custom services, and shop open/closed toggle.
- **Business Analytics:** Recharts visualizations for today vs. yesterday revenue comparisons, 14-day trends, color vs. B&W distribution, paper sizes, and busiest hours.
- **Permanent QR Code & Printable Poster:** Printable A4 counter poster with shop branding and 5-step instructions.

### Part C — Multi-Printer Management & Windows Printer Agent
- **Dedicated Windows Daemon (`printer-agent/`):**
  - Native PowerShell integration discovering installed Windows printers (`Get-Printer` / `Get-CimInstance Win32_Printer`).
  - Secure pairing handshake with 8-character pairing codes.
  - Auto-downloads approved files via secure tokens.
  - Spools directly to Windows print drivers applying color, duplex, copies, and page range settings.
  - Real-time spooler monitoring (`Get-PrintJob`) reporting `spooling` → `printing` → `completed` / `failed`.
  - Calibration test page generator.
- **Intelligent Queueing:**
  - Strict sequential queue processing per printer (one job at a time per printer).
  - Parallel printing across multiple independent printers.
  - Real-time queue and waiting time calculation based on document pages, copies, and printer PPM speed.

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19 (JavaScript & JSX only), Tailwind CSS v4, Framer Motion, Lucide React, Recharts, Socket.IO Client, QRCode.react, Canvas Confetti |
| **Backend** | Node.js, Express.js, PostgreSQL / Embedded PGlite, Socket.IO, Multer, PDF-Lib, Bcrypt.js, JSON Web Tokens, Cookie-Parser |
| **Printer Agent** | Node.js, Windows PowerShell Spooler APIs, `pdf-to-printer`, SumatraPDF, Axios, Socket.IO Client |

---

## Quick Start & Running the Project

### 1. Launch the Application in VS Code
Open the project root directory in VS Code terminal and run:
```powershell
npm run dev
```
This runs both the Backend Server and the React Frontend concurrently:
- 🌐 **Customer Website:** `http://localhost:5173/` (automatically opens in your browser)
- ⚙️ **Owner Dashboard:** `http://localhost:5173/yashxerox-dashboard`
- 📡 **Backend API & WebSockets Engine:** `http://localhost:5000`

### 2. Run with Windows Printer Agent (All 3 in 1 Command)
To launch the Backend, Frontend, and the Windows Hardware Printer Agent simultaneously:
```powershell
npm run dev:agent
```
Or run the printer agent separately:
```powershell
npm run start:agent
```
The agent connects to `http://localhost:5000`, discovers all physical Windows print drivers, and listens for approved print jobs.

### 3. Log In to the Owner Dashboard
- **URL:** `http://localhost:5173/yashxerox-dashboard`
- **Email:** `yashxerox@yashxerox.com`
- **Password:** `Y@shXerox@90`

---

## Project Structure

```
PrintWeb/
├── client/                     # React 19 + Tailwind CSS Frontend
│   ├── src/
│   │   ├── context/AuthContext.jsx
│   │   ├── layouts/DashboardLayout.jsx
│   │   ├── pages/
│   │   │   ├── customer/
│   │   │   │   ├── CustomerHome.jsx
│   │   │   │   └── OrderTracking.jsx
│   │   │   └── dashboard/
│   │   │       ├── Login.jsx
│   │   │       ├── OrdersDashboard.jsx
│   │   │       ├── PrinterDashboard.jsx
│   │   │       ├── EarningsDashboard.jsx
│   │   │       ├── ServicesDashboard.jsx
│   │   │       ├── AnalyticsDashboard.jsx
│   │   │       └── QRCodeDashboard.jsx
│   │   ├── services/
│   │   │   ├── api.js
│   │   │   └── socket.js
│   │   ├── App.jsx
│   │   ├── index.css
│   │   └── main.jsx
│   └── vite.config.js
│
├── server/                     # Node.js + Express + PostgreSQL Backend
│   ├── controllers/
│   ├── database/
│   │   ├── db.js
│   │   ├── migrate.js
│   │   ├── schema.sql
│   │   └── seed.js
│   ├── middleware/
│   │   ├── auth.js
│   │   └── upload.js
│   ├── routes/
│   ├── services/
│   │   ├── queueService.js
│   │   └── waitingTimeService.js
│   ├── sockets/
│   │   └── socketHandler.js
│   ├── utils/
│   │   ├── priceCalculator.js
│   │   └── tokenGenerator.js
│   └── server.js
│
├── printer-agent/              # Dedicated Windows Printer Agent
│   ├── src/
│   │   ├── connection/socketClient.js
│   │   ├── discovery/printerDiscovery.js
│   │   ├── monitoring/spoolerMonitor.js
│   │   ├── printing/
│   │   │   ├── printSpooler.js
│   │   │   └── testPage.js
│   │   ├── config.js
│   │   ├── index.js
│   │   ├── pair.js
│   │   └── test-print.js
│   └── package.json
│
├── PRINTER_SETUP_GUIDE.md      # Physical Printer Setup Documentation
└── README.md
```
