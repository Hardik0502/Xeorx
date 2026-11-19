# Yash Xerox — Windows Physical Printer Setup & Connection Guide

This guide explains how to connect your physical shop printers (USB, Wi-Fi, Ethernet/LAN, and Windows installed drivers) to the **Yash Xerox Cloud Engine** using the dedicated **Windows Printer Agent**.

---

## Architecture Overview

```
[ Customer Phone ] ──> Scans QR ──> Uploads Docs & Places Order (Token: YX-1)
                                      │
                                      ▼
                           [ Yash Xerox Cloud Server ]
                                      │
                                      │  Owner clicks "ACCEPT ORDER"
                                      │  Selects "HP LaserJet"
                                      ▼
                        [ Windows Printer Agent Daemon ]
                                      │
                                      │  Auto-downloads authorized doc
                                      │  Applies B&W/Colour/Duplex/PaperSize
                                      ▼
                          [ Windows Print Spooler ]
                                      │
                         ┌────────────┴────────────┐
                         ▼                         ▼
                  [ USB Printer ]           [ Network Printer ]
               (HP LaserJet M404n)       (Canon imageRUNNER Colour)
```

---

## 7-Step Connection Guide

### Step 1 — Connect Your Printer to the Computer
- **USB Connection:** Plug the USB cable from the printer directly into the computer where the Yash Xerox Agent is running.
- **Wi-Fi / Ethernet LAN:** Ensure both the printer and the shop computer are connected to the same local network subnet.

### Step 2 — Verify Windows Recognizes the Printer
Before connecting to Yash Xerox, Windows must be able to print to it natively:
1. Open **Windows Settings** (`Win + I`) → **Bluetooth & devices** → **Printers & scanners**.
2. Confirm your printer is listed with status **"Ready"** or **"Idle"**.
3. Click the printer → **Print a test page** to ensure the Windows driver functions properly.

### Step 3 — Open the Yash Xerox Windows Printer Agent
Open PowerShell or Command Prompt, and navigate to the agent directory:
```powershell
cd "d:\Hardik\Antigravity try\PrintWeb\printer-agent"
```

### Step 4 — Generate a Pairing Code from the Dashboard
1. Log into your Dashboard: `http://localhost:5173/yashxerox-dashboard`
2. Navigate to **Connected Printers** in the sidebar.
3. Click the **"Pair Windows Agent"** button.
4. An 8-character pairing code (e.g., `YX-A7B8C9`) will be generated (valid for 15 minutes).

### Step 5 — Pair the Agent Workstation
In your terminal inside `printer-agent`, run:
```powershell
npm run pair
```
Enter the 8-character pairing code when prompted. The agent will exchange credentials with the server and store its pairing token securely in `.agent-config.json`.

### Step 6 — Start the Automated Print Spooler
Start the background agent daemon:
```powershell
npm start
```
The agent will:
- Discover all installed Windows printers automatically.
- Maintain an active WebSocket link with the Yash Xerox backend.
- Listen for approved orders.

### Step 7 — Run Verification Test Print
From the **Connected Printers** section on the dashboard, click **"Test Print"** next to your printer.
The agent will spool an official **Yash Xerox Alignment & Calibration Page** to verify print margins, color swatches, and hardware connectivity.

---

## Automatic Printing Rules

1. **Owner Approval Required:** Documents **NEVER** print automatically when placed. They only enter the physical printer queue when the owner clicks **"ACCEPT ORDER"**.
2. **Sequential Queueing:** If 5 orders are approved for the same printer, they print one by one in chronological order.
3. **Multi-Printer Parallelism:** Different printers (e.g., HP B&W and Canon Colour) can print simultaneously without collision.
4. **Failure Recovery:** If paper runs out or a jam occurs, the job is preserved in the queue and an alert is shown on the dashboard for retry or printer reassignment.

---

## Troubleshooting

| Problem | Cause | Solution |
| :--- | :--- | :--- |
| **Printer shows "Disconnected"** | USB loose or Wi-Fi dropped | Check cable, power cycle printer, verify IP on network. |
| **Spooler error / Job stuck** | Windows Spooler service hung | Run PowerShell as Admin: `Restart-Service Spooler`. |
| **Pairing code expired** | 15-minute validity window elapsed | Generate a new code from the dashboard and re-run `npm run pair`. |
| **Agent disconnected** | Node process stopped | Run `npm start` in `printer-agent/`. |
