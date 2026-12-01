const db = require('../database/db');

function toPaise(rupees) {
  const num = Number(rupees);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

function fromPaise(paise) {
  return Number((paise / 100).toFixed(2));
}

/**
 * Parses page range strings like "1-5, 8, 10-15" and returns count of selected pages.
 * If range is 'all' or empty, returns totalDocumentPages.
 */
function parsePageSelectionCount(pageSelection, totalDocumentPages) {
  if (!Number.isInteger(totalDocumentPages) || totalDocumentPages < 1) {
    throw new Error('Document page count is missing or invalid.');
  }
  if (!pageSelection || String(pageSelection).trim().toLowerCase() === 'all') {
    return totalDocumentPages;
  }

  const parts = String(pageSelection)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const selectedPages = new Set();

  for (const part of parts) {
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-').map((s) => s.trim());
      const start = Math.max(1, parseInt(startStr, 10) || 1);
      const end = Math.min(totalDocumentPages, parseInt(endStr, 10) || totalDocumentPages);
      for (let i = start; i <= end; i++) {
        selectedPages.add(i);
      }
    } else {
      const page = parseInt(part, 10);
      if (page >= 1 && page <= totalDocumentPages) {
        selectedPages.add(page);
      }
    }
  }

  return selectedPages.size > 0 ? selectedPages.size : totalDocumentPages;
}

/**
 * Calculates authoritative price for a single verified document using integer paise math.
 */
function calculateDocumentPriceSync(doc, servicesMap) {
  const settings =
    typeof doc.printSettings === 'string'
      ? JSON.parse(doc.printSettings || '{}')
      : doc.printSettings || {};

  const verifiedPageCount = parseInt(doc.pageCount, 10);
  if (!Number.isInteger(verifiedPageCount) || verifiedPageCount < 1) {
    throw new Error(
      `Cannot calculate price for "${doc.originalName || doc.name || 'Document'}": verified page count is missing.`
    );
  }

  const pagesToPrint = parsePageSelectionCount(settings.pageSelection, verifiedPageCount);
  const copies = Math.max(1, parseInt(settings.copies, 10) || 1);
  const colorMode = (settings.colour || 'bw').toLowerCase() === 'colour' ? 'colour' : 'bw';
  const paperSize = (settings.paperSize || 'A4').toUpperCase();
  const sides = (settings.sides || 'single').toLowerCase() === 'double' ? 'double' : 'single';

  let serviceCode = 'bw_a4';
  if (paperSize === 'A3') {
    serviceCode = colorMode === 'colour' ? 'colour_a3' : 'bw_a3';
  } else if (paperSize === 'A5') {
    serviceCode = colorMode === 'colour' ? 'colour_a5' : 'bw_a5';
  } else if (paperSize === 'LEGAL') {
    serviceCode = colorMode === 'colour' ? 'colour_legal' : 'bw_legal';
  } else {
    serviceCode = colorMode === 'colour' ? 'colour_a4' : 'bw_a4';
  }

  const fallbackService = servicesMap[colorMode === 'colour' ? 'colour_a4' : 'bw_a4'];
  const service = servicesMap[serviceCode] || fallbackService;
  if (service && service.is_enabled === false) {
    throw new Error(`Selected service "${service.name}" is currently disabled by shop.`);
  }

  const ratePerPage = service
    ? parseFloat(service.price_per_unit)
    : colorMode === 'colour'
    ? 10.0
    : 1.0;
  const ratePaise = toPaise(ratePerPage);
  const minQty = service ? Math.max(1, parseInt(service.min_quantity, 10) || 1) : 1;

  // Distinguish logical printable pages from physical sheets when duplex printing is enabled
  const logicalPages = pagesToPrint * copies;
  const sheetsPerCopy = sides === 'double' ? Math.ceil(pagesToPrint / 2) : pagesToPrint;
  const physicalSheets = sheetsPerCopy * copies;
  const billableUnits = Math.max(physicalSheets, minQty);

  const printCostPaise = billableUnits * ratePaise;

  // Additional finishing/binding services
  let servicesCostPaise = 0;
  const appliedServices = [];
  const processedServiceCodes = new Set();

  if (settings.binding && settings.binding !== 'none') {
    const bindCode = String(settings.binding).toLowerCase().replace(/ /g, '_');
    const bindSvc = servicesMap[bindCode] || servicesMap[settings.binding];
    let bPrice = 0;
    let bName = 'Binding';

    if (bindSvc) {
      if (bindSvc.is_enabled === false) {
        throw new Error(`Binding service "${bindSvc.name}" is currently disabled.`);
      }
      bPrice = parseFloat(bindSvc.price_per_unit);
      bName = bindSvc.name;
    } else if (bindCode.includes('hard')) {
      bPrice = 80;
      bName = 'Hard Binding';
    } else if (bindCode.includes('book')) {
      bPrice = 50;
      bName = 'Book Binding';
    } else if (bindCode.includes('spiral')) {
      bPrice = 30;
      bName = 'Spiral Binding';
    }

    const bindItemPaise = toPaise(bPrice) * copies;
    servicesCostPaise += bindItemPaise;
    processedServiceCodes.add(bindCode);
    appliedServices.push({
      code: bindCode,
      name: bName,
      cost: fromPaise(bindItemPaise),
      unit_type: 'item',
      price_per_unit: bPrice,
    });
  }

  if (Array.isArray(settings.services)) {
    for (const serviceIdOrCode of settings.services) {
      const codeKey = String(serviceIdOrCode).toLowerCase().replace(/ /g, '_');
      if (processedServiceCodes.has(codeKey) || codeKey === 'none') continue;

      const svc = servicesMap[serviceIdOrCode] || servicesMap[codeKey];
      if (svc && svc.is_enabled !== false) {
        const svcPrice = parseFloat(svc.price_per_unit);
        const svcPaise = toPaise(svcPrice);
        let costPaise = 0;
        if (svc.unit_type === 'page') {
          costPaise = logicalPages * svcPaise;
        } else if (svc.unit_type === 'sheet') {
          costPaise = physicalSheets * svcPaise;
        } else {
          costPaise = copies * svcPaise;
        }
        servicesCostPaise += costPaise;
        processedServiceCodes.add(codeKey);
        appliedServices.push({
          code: svc.code,
          name: svc.name,
          cost: fromPaise(costPaise),
          unit_type: svc.unit_type,
          price_per_unit: svcPrice,
        });
      }
    }
  }

  const documentTotalPaise = printCostPaise + servicesCostPaise;

  return {
    documentName: doc.originalName || doc.name || 'Document',
    actualPages: verifiedPageCount,
    pagesToPrint,
    totalPrintedPages: logicalPages,
    physicalSheets,
    billableUnits,
    copies,
    colorMode,
    paperSize,
    sides,
    ratePerPage,
    printCost: fromPaise(printCostPaise),
    appliedServices,
    servicesCost: fromPaise(servicesCostPaise),
    documentTotal: fromPaise(documentTotalPaise),
    documentTotalPaise,
  };
}

async function calculateDocumentPrice(doc, servicesMap) {
  return calculateDocumentPriceSync(doc, servicesMap);
}

/**
 * Independent backend calculation for an entire order.
 * Accepts verified documents (pageCount already populated from DB uploaded_documents).
 */
async function calculateOrderTotal(documents, customServicesRows = null) {
  const servicesRows =
    customServicesRows || (await db.query('SELECT * FROM services')).rows;
  const servicesMap = {};
  for (const s of servicesRows) {
    servicesMap[s.code] = s;
    servicesMap[s.id] = s;
  }

  let totalPages = 0;
  let totalPhysicalSheets = 0;
  let totalCopies = 0;
  let grandTotalPaise = 0;
  const documentBreakdowns = [];

  for (const doc of documents) {
    const breakdown = calculateDocumentPriceSync(doc, servicesMap);
    totalPages += breakdown.totalPrintedPages;
    totalPhysicalSheets += breakdown.physicalSheets;
    totalCopies += breakdown.copies;
    grandTotalPaise += breakdown.documentTotalPaise;
    documentBreakdowns.push(breakdown);
  }

  return {
    totalPages,
    totalPhysicalSheets,
    totalCopies,
    grandTotal: fromPaise(grandTotalPaise),
    documentBreakdowns,
  };
}

module.exports = {
  toPaise,
  fromPaise,
  parsePageSelectionCount,
  calculateDocumentPrice,
  calculateDocumentPriceSync,
  calculateOrderTotal,
};
