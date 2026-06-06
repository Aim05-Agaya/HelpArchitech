const FOOT_INCH_PATTERN = /^\s*(-?\d+(?:\.\d+)?)\s*(?:'|ft)?\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in)?)?\s*$/i;

export function uid(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function round2(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function parseNumber(value, fallback = 0) {
  if (value === "" || value === null || value === undefined) return fallback;
  const parsed = Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function parseFeetToken(token) {
  const text = String(token || "").trim().replace(/[’]/g, "'").replace(/[”]/g, '"');
  if (!text) return 0;

  const match = text.match(FOOT_INCH_PATTERN);
  if (match) {
    const feet = parseFloat(match[1] || "0");
    const inches = parseFloat(match[2] || "0");
    const sign = feet < 0 ? -1 : 1;
    return feet + sign * (inches / 12);
  }

  const numeric = parseFloat(text.replace(/[^0-9.-]/g, ""));
  return Number.isFinite(numeric) ? numeric : 0;
}

export function parseLinearExpression(expression) {
  const text = String(expression || "").trim();
  if (!text) return 0;

  return text
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((sum, part) => sum + parseFeetToken(part), 0);
}

export function parseDimension(rawDimension) {
  const original = String(rawDimension || "").trim();
  if (!original) {
    return { kind: "blank", width: 0, height: 0, baseArea: 0, display: "" };
  }

  const normalized = original
    .replace(/[×*]/g, "x")
    .replace(/\s+by\s+/gi, "x")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");

  const parts = normalized.split(/\s*x\s*/i).map((part) => part.trim());

  if (parts.length >= 2) {
    const width = parseLinearExpression(parts[0]);
    const height = parseLinearExpression(parts.slice(1).join("x"));
    const baseArea = width === 0 || height === 0 ? width || height : width * height;

    return {
      kind: width === 0 || height === 0 ? "linear-from-zero-side" : "area",
      width,
      height,
      baseArea: round2(baseArea),
      display: original,
    };
  }

  const baseArea = parseLinearExpression(normalized);
  return {
    kind: normalized.includes("+") ? "linear-sum" : "linear",
    width: baseArea,
    height: 0,
    baseArea: round2(baseArea),
    display: original,
  };
}

export function calculateArea(dimension, repeat = 1) {
  const parsed = parseDimension(dimension);
  const multiplier = parseNumber(repeat, 1);
  return round2(parsed.baseArea * multiplier);
}

export function isBlankMeasurementRow(row) {
  return !String(row.room || "").trim()
    && !String(row.materialLocation || "").trim()
    && !String(row.dimension || "").trim()
    && !String(row.repeat || "").trim();
}

export function normalizeMaterialName(value) {
  const text = String(value || "").trim();
  if (!text) return "";

  const lower = text.toLowerCase();
  const aliases = [
    ["gypsum", "Gypsum Ceiling"],
    ["ceiling", "Ceiling"],
    ["groove", "Groove"],
    ["tancha", "Tancha"],
    ["floor", "Flooring"],
    ["pvc", "PVC Ceiling"],
    ["truck", "Truck light"],
    ["shifting", "Material Shifting Charge"],
    ["pop", "POP"],
    ["p.o.p", "POP"],
    ["plaster", "POP"],
  ];

  const found = aliases.find(([needle]) => lower.includes(needle));
  if (found) return found[1];

  return text
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

export function inferMaterialFromText(text, fallback = "") {
  const material = normalizeMaterialName(text);
  if (!material) return fallback;

  const known = ["POP", "Gypsum Ceiling", "Ceiling", "Groove", "Tancha", "Flooring", "PVC Ceiling"];
  if (known.includes(material)) return material;

  return fallback;
}

export function looksLikeMaterialHeader(row, previousWasBlank, currentMaterial) {
  const label = String(row.materialLocation || "").trim();
  const hasDimension = String(row.dimension || "").trim();
  const hasRepeat = String(row.repeat || "").trim();
  if (!label || hasDimension || hasRepeat) return false;

  const normalized = normalizeMaterialName(label);
  const exactMaterials = new Set([
    "POP",
    "Groove",
    "Ceiling",
    "Gypsum Ceiling",
    "Tancha",
    "Flooring",
    "PVC Ceiling",
    "Truck light",
    "Material Shifting Charge",
  ]);

  return previousWasBlank || !currentMaterial || exactMaterials.has(normalized);
}
