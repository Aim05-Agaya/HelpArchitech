import {
  calculateArea,
  inferMaterialFromText,
  isBlankMeasurementRow,
  looksLikeMaterialHeader,
  normalizeMaterialName,
  parseDimension,
  parseNumber,
  round2,
} from "./measurements.js";

function overrideKey(roomName, materialName) {
  return `${roomName}|||${materialName}`;
}

function hasOverride(value) {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

function roundMoney(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value);
}

export function enrichRows(rows) {
  let currentRoom = "";
  let currentMaterial = "POP";
  let previousWasBlank = true;
  let materialGroupIndex = 0;

  return rows.map((row, index) => {
    const isBlank = isBlankMeasurementRow(row);
    const rowRoom = String(row.room || "").trim();

    if (rowRoom) {
      currentRoom = rowRoom;
      currentMaterial = row.materialHint ? normalizeMaterialName(row.materialHint) : currentMaterial || "POP";
      previousWasBlank = false;
    }

    const isMaterialHeader = looksLikeMaterialHeader(row, previousWasBlank, currentMaterial);
    if (isMaterialHeader) {
      currentMaterial = normalizeMaterialName(row.materialLocation);
      materialGroupIndex += 1;
    }

    const inferred = row.materialHint
      ? normalizeMaterialName(row.materialHint)
      : inferMaterialFromText(row.materialLocation, currentMaterial || "POP");

    const material = isMaterialHeader ? currentMaterial : inferred || currentMaterial || "POP";
    const area = isBlank || isMaterialHeader ? 0 : calculateArea(row.dimension, row.repeat);
    const parsedDimension = parseDimension(row.dimension);

    const enriched = {
      ...row,
      index,
      roomName: currentRoom || "Unassigned Room",
      materialName: material,
      isBlank,
      isMaterialHeader,
      groupIndex: materialGroupIndex,
      parsedDimension,
      area,
    };

    previousWasBlank = isBlank;
    return enriched;
  });
}

export function getMeasurementLines(rows) {
  return enrichRows(rows).filter((row) => !row.isBlank && !row.isMaterialHeader && String(row.dimension || "").trim());
}

export function buildMeasurementDisplayRows(rows) {
  const enriched = enrichRows(rows);
  const displayRows = [];
  let block = null;

  const flushBlock = () => {
    if (!block || block.lineCount === 0) {
      block = null;
      return;
    }

    displayRows.push({
      type: "subtotal",
      id: `subtotal_${block.roomName}_${block.materialName}_${block.groupIndex}_${displayRows.length}`,
      roomName: block.roomName,
      materialName: block.materialName,
      groupIndex: block.groupIndex,
      total: round2(block.total),
      lineCount: block.lineCount,
    });
    block = null;
  };

  enriched.forEach((row) => {
    if (row.isBlank) {
      if (row.blockEnd) flushBlock();
      displayRows.push({ type: "blank", row });
      return;
    }

    if (row.isMaterialHeader) {
      displayRows.push({ type: "row", row });
      return;
    }

    const blockChanged = !block
      || block.roomName !== row.roomName
      || block.materialName !== row.materialName
      || block.groupIndex !== row.groupIndex;

    if (blockChanged) {
      block = {
        roomName: row.roomName,
        materialName: row.materialName,
        groupIndex: row.groupIndex,
        total: 0,
        lineCount: 0,
      };
    }

    block.total += row.area;
    block.lineCount += 1;
    displayRows.push({ type: "row", row });
  });

  return displayRows;
}

export function buildSummary(rows, overrides = {}) {
  const lines = getMeasurementLines(rows);
  const roomOrder = [];
  const materialOrder = [];
  const roomMaterialTotals = new Map();
  const traces = {};

  lines.forEach((line) => {
    if (!roomOrder.includes(line.roomName)) roomOrder.push(line.roomName);
    if (!materialOrder.includes(line.materialName)) materialOrder.push(line.materialName);

    const key = `${line.roomName}|||${line.materialName}`;
    roomMaterialTotals.set(key, round2((roomMaterialTotals.get(key) || 0) + line.area));
    if (!traces[key]) traces[key] = [];
    traces[key].push(line.area);
  });

  const rowsByRoom = roomOrder.map((roomName, roomIndex) => {
    const materials = {};
    const rawMaterials = {};
    materialOrder.forEach((material) => {
      const key = overrideKey(roomName, material);
      const rawValue = round2(roomMaterialTotals.get(key) || 0);
      rawMaterials[material] = rawValue;
      materials[material] = hasOverride(overrides.cells?.[key])
        ? round2(parseNumber(overrides.cells[key], rawValue))
        : rawValue;
    });

    const rawRoomTotal = round2(materialOrder.reduce((sum, material) => sum + (materials[material] || 0), 0));
    const roomTotal = hasOverride(overrides.roomTotals?.[roomName])
      ? round2(parseNumber(overrides.roomTotals[roomName], rawRoomTotal))
      : rawRoomTotal;

    return {
      srNo: roomIndex + 1,
      roomName,
      materials,
      rawMaterials,
      roomTotal,
      rawRoomTotal,
    };
  });

  const totals = {};
  const rawTotals = {};
  materialOrder.forEach((material) => {
    const rawTotal = round2(rowsByRoom.reduce((sum, room) => sum + (room.materials[material] || 0), 0));
    rawTotals[material] = rawTotal;
    totals[material] = hasOverride(overrides.totals?.[material])
      ? round2(parseNumber(overrides.totals[material], rawTotal))
      : rawTotal;
  });

  return {
    materials: materialOrder,
    rows: rowsByRoom,
    totals,
    rawTotals,
    traces,
    lines,
  };
}

export function getRateForMaterial(materialName, rateMaster = [], rateOverrides = {}) {
  if (hasOverride(rateOverrides?.[materialName])) {
    return {
      rate: parseNumber(rateOverrides[materialName], 0),
      unit: "",
      source: "override",
    };
  }

  const normalized = normalizeMaterialName(materialName);
  const match = rateMaster.find((item) => normalizeMaterialName(item.particular) === normalized);

  return {
    rate: parseNumber(match?.rate, 0),
    unit: match?.unit || "",
    source: match ? "rate-master" : "missing",
  };
}

export function buildBill(project, rateMaster = []) {
  const summary = buildSummary(project.measurements, project.summaryOverrides || {});
  const rateOverrides = project.rateOverrides || project.rates || {};
  const particularOverrides = project.billParticularOverrides || {};
  const billExtras = project.billExtras || project.additionalRows || [];
  const adjustments = project.adjustments || [];

  const items = summary.materials
    .filter((material) => (summary.totals[material] || 0) !== 0)
    .map((material, index) => {
      const particular = particularOverrides[material] || material;
      const qty = round2(summary.totals[material] || 0);
      const materialRateOverride = hasOverride(rateOverrides[material]) ? { [particular]: rateOverrides[material] } : rateOverrides;
      const rateInfo = getRateForMaterial(particular, rateMaster, materialRateOverride);
      return {
        id: material,
        materialName: material,
        srNo: index + 1,
        particular,
        qty,
        rate: rateInfo.rate,
        unit: rateInfo.unit,
        rateSource: rateInfo.source,
        amount: roundMoney(qty * rateInfo.rate),
        source: "summary",
      };
    });

  const autoTotal = roundMoney(items.reduce((sum, item) => sum + item.amount, 0));
  const manualItems = billExtras
    .filter((row) => String(row.label || "").trim() || parseNumber(row.amount, 0) !== 0)
    .map((row, index) => {
      const qty = parseNumber(row.qty, 0);
      const rate = parseNumber(row.rate, 0);
      const amount = String(row.amount || "").trim()
        ? parseNumber(row.amount, 0)
        : roundMoney(qty * rate);

      return {
        id: row.id,
        srNo: items.length + index + 1,
        particular: row.label || "Manual Adjustment",
        qty: row.qty,
        rate: row.rate,
        unit: row.unit || "",
        amount: roundMoney(amount),
        source: "manual",
      };
    });

  const manualTotal = roundMoney(manualItems.reduce((sum, item) => sum + item.amount, 0));
  const subTotal = roundMoney(autoTotal + manualTotal);
  const activeAdjustments = adjustments
    .filter((row) => row.type && row.type !== "none")
    .filter((row) => String(row.label || "").trim() || parseNumber(row.value, 0) !== 0)
    .map((row) => {
      const value = parseNumber(row.value, 0);
      const isPercent = row.type === "discount";
      const amount = isPercent ? roundMoney((subTotal * value) / 100) : roundMoney(value);
      const sign = ["discount", "amountLess", "paid"].includes(row.type) ? -1 : 1;
      return {
        ...row,
        label: row.label || adjustmentLabel(row.type),
        value,
        isPercent,
        amount,
        signedAmount: sign * amount,
      };
    });
  const adjustmentTotal = roundMoney(activeAdjustments.reduce((sum, row) => sum + row.signedAmount, 0));
  const grandTotal = roundMoney(subTotal + adjustmentTotal);

  return {
    summary,
    items,
    manualItems,
    allRows: [...items, ...manualItems],
    autoTotal,
    manualTotal,
    subTotal,
    adjustments: activeAdjustments,
    adjustmentTotal,
    grandTotal,
  };
}

export function adjustmentLabel(type) {
  const labels = {
    discount: "Discount",
    amountLess: "Amount Less",
    paid: "Paid",
    none: "None",
  };
  return labels[type] || "Adjustment";
}
