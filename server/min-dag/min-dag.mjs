// Standalone Node adapter. No default provider, storage binding or mounted route.
const keys = ["id", "area", "title", "next", "reason", "due", "status", "source"];
const statuses = new Set(["now", "waiting", "later", "done"]);
const sourceStatuses = new Set(["ok", "partial", "unavailable"]);

function assert(ok) {
  if (!ok) throw new Error("invalid_snapshot");
}

function record(value, fields, optional = []) {
  assert(value && Object.getPrototypeOf(value) === Object.prototype);
  for (const key of fields) assert(Object.hasOwn(value, key));
  for (const key of Reflect.ownKeys(value)) {
    assert(fields.includes(key) || optional.includes(key));
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    assert(descriptor && "value" in descriptor);
  }
}

function label(value, maxLength) {
  assert(typeof value === "string" && value.trim() && value.length <= maxLength);
  // Only short plain labels. There is deliberately no dynamic link field.
  assert(!/[<>@\p{Cc}\p{Cf}]|[a-z][a-z0-9+.-]*:|\/\/|www\.|\p{L}\.\p{L}/iu.test(value));
  return value;
}

function date(value) {
  assert(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value));
  assert(Number.isFinite(Date.parse(value)));
  assert(new Date(value).toISOString().slice(0, 10) === value);
  return value;
}

function timestamp(asOf) {
  assert(typeof asOf === "string" && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(asOf));
  date(asOf.slice(0, 10));
  return asOf;
}

function key(value) {
  assert(typeof value === "string" && /^[a-zA-Z0-9_-]{1,48}$/.test(value));
  return value;
}

function projectList(rows, project, uniqueBy) {
  assert(Array.isArray(rows) && rows.length <= 50);
  const result = [], seen = new Set();
  for (let i = 0; i < rows.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(rows, i);
    assert(descriptor && "value" in descriptor);
    const row = project(descriptor.value);
    const id = uniqueBy(row);
    assert(!seen.has(id));
    seen.add(id);
    result.push(row);
  }
  return result;
}

function projectItem(item) {
  record(item, keys, ["revision", "priority", "reviewOn"]);
  const { id, area, title, next, reason, due, status, source } = item;
  assert(statuses.has(status));
  const row = {
    id: key(id), area: label(area, 60), title: label(title, 120), next: label(next, 320),
    reason: label(reason, 320), due: due === null ? null : date(due),
    status, source: label(source, 60),
  };
  if (Object.hasOwn(item, "revision")) row.revision = key(item.revision);
  if (Object.hasOwn(item, "priority")) {
    assert(Number.isInteger(item.priority) && item.priority >= 1 && item.priority <= 5);
    row.priority = item.priority;
  }
  if (Object.hasOwn(item, "reviewOn"))
    row.reviewOn = item.reviewOn === null ? null : date(item.reviewOn);
  return row;
}

function projectSource(entry) {
  record(entry, ["name", "status", "asOf"]);
  const { name, status, asOf } = entry;
  assert(sourceStatuses.has(status));
  return { name: label(name, 60).trim(), status, asOf: asOf === null ? null : timestamp(asOf) };
}

export function validateSnapshot(value) {
  record(value, ["asOf", "items"], ["day", "sources"]);
  const result = {
    asOf: timestamp(value.asOf),
    items: projectList(value.items, projectItem, row => row.id),
  };
  if (Object.hasOwn(value, "day")) result.day = date(value.day);
  if (Object.hasOwn(value, "sources"))
    result.sources = projectList(value.sources, projectSource, row => row.name.toLowerCase());
  return result;
}

export function createDayHandler({ identity, env, readSnapshot }) {
  return async function minDag(req, res) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    function reply(status, body) {
      res.statusCode = status;
      res.end(JSON.stringify(body));
    }
    if (req.url !== "/api/min-dag") return reply(404, { code: "not_found" });
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return reply(405, { code: "get_only" });
    }
    try {
      const owner = env.MIN_DAG_OWNER_EMAIL;
      const origin = env.CASTING_ORIGIN;
      if (typeof owner !== "string" || !owner.trim() || owner !== env.CASTING_ADMIN_EMAIL ||
          !origin || new URL(origin).origin !== origin || !origin.startsWith("https://"))
        return reply(503, { code: "disabled" });

      const h = req.headers;
      if (origin !== "https://" + h.host || h.authorization !== undefined ||
          (h.origin !== undefined && h.origin !== origin) ||
          (h["sec-fetch-site"] !== undefined && h["sec-fetch-site"] !== "same-origin"))
        return reply(403, { code: "denied" });
      const actor = identity(req, env);
      if (!actor) return reply(401, { code: "login_required" });
      if (actor.role !== "admin" || actor.name !== owner)
        return reply(403, { code: "denied" });

      // The private provider is already owner-scoped. No request input reaches it.
      return reply(200, validateSnapshot(await readSnapshot()));
    } catch {
      return reply(503, { code: "unavailable" });
    }
  };
}
