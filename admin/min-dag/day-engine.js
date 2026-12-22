(function () {
  "use strict";

  const statuses = new Set(["now", "waiting", "later", "done"]);
  const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const field = (record, key) => isRecord(record)
    ? Object.getOwnPropertyDescriptor(record, key)?.value
    : undefined;

  // Calendar days are supplied by the caller. Never consult the current clock.
  function date(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const time = Date.parse(value + "T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
      ? value : null;
  }

  function decisionDate(at) {
    if (Number.isSafeInteger(at) && Math.abs(at) <= 8.64e15) at = new Date(at).toISOString();
    if (typeof at !== "string") return null;
    if (at.length === 10) return date(at);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.test(at)) return null;
    const day = date(at.slice(0, 10));
    if (!day || !/(Z|[+-]\d{2}:\d{2})$/.test(at)) return day;
    const instant = Date.parse(at);
    if (!Number.isFinite(instant)) return null;
    return new Date(instant).toLocaleDateString("sv-SE", { timeZone: "Europe/Copenhagen" });
  }

  function choiceFor(item, decisions) {
    const id = field(item, "id");
    if (typeof id !== "string" || !id.trim()) return null;
    const choice = field(decisions, id);
    if (!statuses.has(field(choice, "status"))) return null;
    // Older items without revisions match only decisions made on that same version.
    const revision = field(item, "revision") ?? "";
    return typeof revision === "string" && (field(choice, "revision") ?? "") === revision
      ? choice : null;
  }

  function ready(status, source, today) {
    if (status === "now") return true;
    if (!today || (status !== "waiting" && status !== "later")) return false;
    const review = date(field(source, "reviewOn"));
    return review !== null && review <= today;
  }

  function compare(a, b) {
    // Explicit picks come first, followed by personal follow-ups, oldest first.
    if (a.manual !== b.manual) return b.manual - a.manual;
    if (a.review !== b.review) return a.review < b.review ? -1 : 1;
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.due !== b.due) return a.due < b.due ? -1 : 1;
    return a.index - b.index;
  }

  // Every valid input record is returned once and by reference, with no writes to it.
  function plan(items, decisions, today) {
    const groups = { now: [], waiting: [], later: [], done: [] };
    if (!Array.isArray(items)) return groups;
    const day = date(today);
    const candidates = [];
    items.forEach((item, index) => {
      if (!isRecord(item)) return;
      const base = field(item, "status");
      if (!statuses.has(base)) {
        groups.later.push(item);
        return;
      }
      const choice = choiceFor(item, decisions);
      const current = choice || item;
      const status = field(current, "status");
      const review = choice && (status === "later" || status === "waiting") &&
        ready(status, choice, day) ? date(field(choice, "reviewOn")) : null;
      const manual = choice && status === "now" ? 2 : review ? 1 : 0;
      const scheduled = ready(base, item, day);
      // Completing one of today's three does not quietly assign a fourth task.
      // Explicit additions always rank ahead of these reserved places.
      const completed = status === "done" && choice && scheduled;
      const completedOn = completed && decisionDate(field(choice, "at"));
      const reserve = completed && (!completedOn || day === completedOn);
      if (reserve) groups.done.push(item);
      else if (!ready(status, current, day)) {
        groups[status].push(item);
        return;
      }
      const p = field(item, "priority");
      candidates.push({
        item, index, reserve, manual, review,
        natural: !manual || scheduled,
        priority: Number.isInteger(p) && p >= 1 && p <= 5 ? p : 3,
        due: date(field(item, "due")) ?? "9999-99-99"
      });
    });
    // Take the original three before removing completed work. A manual addition
    // can use the free place without displacing either remaining scheduled item.
    candidates.sort(compare);
    const original = new Set(candidates.filter(c => c.natural).slice(0, 3));
    for (const c of candidates) {
      if (!c.manual) continue;
      groups[groups.now.length < 3 ? "now" : "later"].push(c.item);
    }
    for (const c of candidates) {
      if (c.manual || c.reserve) continue;
      groups[original.has(c) && groups.now.length < 3 ? "now" : "later"].push(c.item);
    }
    return groups;
  }

  const api = Object.freeze({ plan });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.DayEngine = api;
})();
