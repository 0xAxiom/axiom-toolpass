const MAX_DEPTH = 8;
const MAX_ERRORS = 50;
const MAX_SCHEMA_NODES = 512;
const MAX_PATTERN_LENGTH = 512;

function inspectSchema(schema, path = "$", depth = 0, state = { nodes: 0, errors: [] }) {
  if (state.errors.length >= MAX_ERRORS) return state;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    state.errors.push({ path, code: "invalid_schema", message: "schema node must be an object" });
    return state;
  }
  state.nodes += 1;
  if (state.nodes > MAX_SCHEMA_NODES) {
    state.errors.push({ path, code: "schema_budget", message: `schema exceeds maximum node budget of ${MAX_SCHEMA_NODES}` });
    return state;
  }
  if (depth > MAX_DEPTH) {
    state.errors.push({ path, code: "schema_depth", message: `schema exceeds maximum depth of ${MAX_DEPTH}` });
    return state;
  }
  if (typeof schema.pattern === "string") {
    if (schema.pattern.length > MAX_PATTERN_LENGTH) {
      state.errors.push({ path: `${path}.pattern`, code: "pattern_budget", message: `pattern exceeds maximum length of ${MAX_PATTERN_LENGTH}` });
    } else {
      try { new RegExp(schema.pattern); } catch {
        state.errors.push({ path: `${path}.pattern`, code: "invalid_schema", message: "schema pattern is invalid" });
      }
    }
  }
  if (schema.items) inspectSchema(schema.items, `${path}.items`, depth + 1, state);
  if (schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)) {
    for (const [key, child] of Object.entries(schema.properties)) {
      inspectSchema(child, `${path}.properties.${key}`, depth + 1, state);
      if (state.errors.length >= MAX_ERRORS) break;
    }
  }
  return state;
}

function typeMatches(value, type) {
  if (Array.isArray(type)) return type.some((candidate) => typeMatches(value, candidate));
  switch (type) {
    case "null": return value === null;
    case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    default: return true;
  }
}

function schemaSummary(schema) {
  const type = Array.isArray(schema.type) ? schema.type.join("|") : schema.type || "any";
  const keys = schema && schema.properties && typeof schema.properties === "object"
    ? Object.keys(schema.properties).slice(0, 20)
    : [];
  return { type, propertyCount: keys.length, properties: keys };
}

function validateValue(value, schema, path, errors, depth) {
  if (errors.length >= MAX_ERRORS) return;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    errors.push({ path, code: "invalid_schema", message: "schema node must be an object" });
    return;
  }
  if (depth > MAX_DEPTH) {
    errors.push({ path, code: "max_depth", message: `value exceeds maximum validation depth of ${MAX_DEPTH}` });
    return;
  }
  if (schema.type && !typeMatches(value, schema.type)) {
    errors.push({ path, code: "type", message: `expected ${Array.isArray(schema.type) ? schema.type.join(" or ") : schema.type}` });
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => Object.is(candidate, value))) {
    errors.push({ path, code: "enum", message: "value is not in enum" });
  }
  if (typeof value === "string") {
    if (Number.isInteger(schema.minLength) && value.length < schema.minLength) errors.push({ path, code: "minLength", message: `minimum length is ${schema.minLength}` });
    if (Number.isInteger(schema.maxLength) && value.length > schema.maxLength) errors.push({ path, code: "maxLength", message: `maximum length is ${schema.maxLength}` });
    if (schema.pattern) {
      try {
        if (!new RegExp(schema.pattern).test(value)) errors.push({ path, code: "pattern", message: "value does not match pattern" });
      } catch {
        errors.push({ path, code: "invalid_schema", message: "schema pattern is invalid" });
      }
    }
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push({ path, code: "minimum", message: `minimum is ${schema.minimum}` });
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push({ path, code: "maximum", message: `maximum is ${schema.maximum}` });
  }
  if (Array.isArray(value) && schema.items) {
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems) errors.push({ path, code: "minItems", message: `minimum item count is ${schema.minItems}` });
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) errors.push({ path, code: "maxItems", message: `maximum item count is ${schema.maxItems}` });
    value.slice(0, 256).forEach((item, index) => validateValue(item, schema.items, `${path}[${index}]`, errors, depth + 1));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const key of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) errors.push({ path: `${path}.${key}`, code: "required", message: "required property is missing" });
    }
    for (const [key, child] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) validateValue(value[key], child, `${path}.${key}`, errors, depth + 1);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) errors.push({ path: `${path}.${key}`, code: "additionalProperties", message: "unexpected property" });
      }
    }
  }
}

export function checkAgentOutput({ schema, output }) {
  const schemaInspection = inspectSchema(schema);
  const errors = [...schemaInspection.errors];
  if (errors.length === 0) validateValue(output, schema, "$", errors, 0);
  return {
    valid: errors.length === 0,
    errors,
    checkedAt: new Date().toISOString(),
    schemaSummary: schemaSummary(schema),
    evidence: {
      validator: "agent-output-check-v1",
      maxDepth: MAX_DEPTH,
      maxErrors: MAX_ERRORS,
      maxSchemaNodes: MAX_SCHEMA_NODES,
      maxPatternLength: MAX_PATTERN_LENGTH,
      schemaNodes: schemaInspection.nodes,
      errorCount: errors.length,
      inputType: Array.isArray(output) ? "array" : output === null ? "null" : typeof output,
    },
  };
}
