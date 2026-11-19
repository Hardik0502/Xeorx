const db = require('../database/db');

/**
 * Parses page range strings like "1-5, 8, 10-15" and returns count of selected pages.
 * If range is 'all' or empty, returns totalDocumentPages.
 */
function parsePageSelectionCount(pageSelection, totalDocumentPages) {
  if (!pageSelection || pageSelection.trim().toLowerCase() === 'all') {
    return totalDocumentPages;
  }

  const parts = pageSelection.split(',').map((p) => p.trim()).filter(Boolean);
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
 * Calculates price for a single document based on active database services.
 * Returns breakdown and total estimated cost.
 */
async function calculateDocumentPrice(doc, servicesMap) {
  const settings = typeof doc.printSettings === 'string' ? JSON.parse(doc.printSettings) : (doc.printSettings || {});
  
  const totalPagesInFile = parseInt(doc.pageCount, 10) || 1;
  const pagesToPrint = parsePageSelectionCount(settings.pageSelection, totalPagesInFile);
  const copies = Math.max(1, parseInt(settings.copies, 10) || 1);
  const colorMode = (settings.colour || 'bw').toLowerCase(); // 'bw' or 'colour'
  const paperSize = (settings.paperSize || 'A4').toUpperCase(); // 'A4', 'A3', 'A5', 'LEGAL', 'LETTER', 'CUSTOM'
  const sides = (settings.sides || 'single').toLowerCase(); // 'single' or 'double'

  // Determine rate key
  let serviceCode = 'bw_a4';
  if (paperSize === 'A3') {
    serviceCode = colorMode === 'colour' ? 'colour_a3' : 'bw_a3';
  } else if (paperSize === 'A5') {
    serviceCode = colorMode === 'colour' ? 'colour_a5' : 'bw_a5';
  } else if (paperSize === 'LEGAL') {
    serviceCode = colorMode === 'colour' ? 'colour_legal' : 'bw_legal';
  } else {
    // Default A4 / Letter / Custom
    serviceCode = colorMode === 'colour' ? 'colour_a4' : 'bw_a4';
  }

  const service = servicesMap[serviceCode] || { price_per_unit: colorMode === 'colour' ? 10.0 : 1.0 };
  const ratePerPage = parseFloat(service.price_per_unit);

  // If double-sided (duplex), 2 pages are printed per physical sheet, halving the billable count
  const billableUnits = sides === 'double' ? Math.ceil(pagesToPrint / 2) : pagesToPrint;
  const printCost = billableUnits * copies * ratePerPage;
  const totalPrintedPages = pagesToPrint * copies;

  // Additional services (binding, finishing) attached to document
  let servicesCost = 0;
  const appliedServices = [];
  const processedServiceCodes = new Set();

  // 1. Direct Binding Option
  if (settings.binding && settings.binding !== 'none') {
    const bindCode = settings.binding.toLowerCase().replace(/ /g, '_');
    const bindSvc = servicesMap[bindCode] || servicesMap[settings.binding];
    let bPrice = 30;
    let bName = 'Binding';

    if (bindSvc && bindSvc.is_enabled) {
      bPrice = parseFloat(bindSvc.price_per_unit);
      bName = bindSvc.name;
    } else {
      if (bindCode.includes('hard')) { bPrice = 80; bName = 'Hard Binding'; }
      else if (bindCode.includes('book')) { bPrice = 50; bName = 'Book Binding'; }
      else if (bindCode.includes('spiral')) { bPrice = 30; bName = 'Spiral Binding'; }
    }

    servicesCost += bPrice;
    processedServiceCodes.add(bindCode);
    appliedServices.push({
      code: bindCode,
      name: bName,
      cost: bPrice,
      unit_type: 'item',
      price_per_unit: bPrice,
    });
  }

  // 2. Extra Services Array
  if (Array.isArray(settings.services)) {
    for (const serviceIdOrCode of settings.services) {
      const codeKey = (serviceIdOrCode + '').toLowerCase().replace(/ /g, '_');
      if (processedServiceCodes.has(codeKey)) continue;

      const svc = servicesMap[serviceIdOrCode] || servicesMap[codeKey];
      if (svc && svc.is_enabled) {
        const svcPrice = parseFloat(svc.price_per_unit);
        let cost = 0;
        if (svc.unit_type === 'page') {
          cost = totalPrintedPages * svcPrice;
        } else if (svc.unit_type === 'sheet') {
          const sheets = sides === 'double' ? Math.ceil(pagesToPrint / 2) : pagesToPrint;
          cost = sheets * copies * svcPrice;
        } else {
          // 'item' or fixed per document
          cost = copies * svcPrice;
        }
        servicesCost += cost;
        processedServiceCodes.add(codeKey);
        appliedServices.push({
          code: svc.code,
          name: svc.name,
          cost,
          unit_type: svc.unit_type,
          price_per_unit: svcPrice,
        });
      }
    }
  }

  const documentTotal = printCost + servicesCost;

  return {
    pagesToPrint,
    totalPrintedPages,
    copies,
    colorMode,
    paperSize,
    sides,
    ratePerPage,
    printCost,
    appliedServices,
    servicesCost,
    documentTotal,
  };
}

/**
 * Independent backend calculation for an entire order.
 */
async function calculateOrderTotal(documents) {
  // Fetch all active services
  const servicesRes = await db.query('SELECT * FROM services');
  const servicesMap = {};
  for (const s of servicesRes.rows) {
    servicesMap[s.code] = s;
    servicesMap[s.id] = s;
  }

  let totalPages = 0;
  let totalCopies = 0;
  let grandTotal = 0.0;
  const documentBreakdowns = [];

  for (const doc of documents) {
    const breakdown = await calculateDocumentPrice(doc, servicesMap);
    totalPages += breakdown.totalPrintedPages;
    totalCopies += breakdown.copies;
    grandTotal += breakdown.documentTotal;
    documentBreakdowns.push(breakdown);
  }

  return {
    totalPages,
    totalCopies,
    grandTotal: Math.round(grandTotal * 100) / 100,
    documentBreakdowns,
  };
}

module.exports = {
  parsePageSelectionCount,
  calculateDocumentPrice,
  calculateOrderTotal,
};
