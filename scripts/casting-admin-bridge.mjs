// Connect an active Codex task to the same persistent inbox Maria reviews.
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
if (existsSync(".env.casting.local"))
  for (const line of readFileSync(".env.casting.local", "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
const [action = "state", filename] = process.argv.slice(2);
const supported = [
  "state",
  "ingest",
  "submit",
  "execution",
  "prepare",
  "instruction",
];
if (!supported.includes(action))
  throw new Error(
    "Use state, ingest, submit, execution, prepare or instruction. This bridge cannot approve requests.",
  );
const origin = process.env.CASTING_ADMIN_URL || process.env.CASTING_ORIGIN;
if (!origin || !process.env.CASTING_WORKER_TOKEN)
  throw new Error("Configure CASTING_ADMIN_URL and CASTING_WORKER_TOKEN.");
if (
  !origin.startsWith("https://") &&
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)
)
  throw new Error("Use HTTPS for hosted connections.");
const body = filename
  ? JSON.parse(readFileSync(resolve(filename), "utf8"))
  : null;
if (action !== "state" && !body)
  throw new Error("Pass a JSON file for mutations.");
const response = await fetch(
  `${origin.replace(/\/$/, "")}/api/casting-admin?action=${action}`,
  {
    method: action === "state" ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${process.env.CASTING_WORKER_TOKEN}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  },
);
const data = await response.json();
if (!response.ok) throw new Error(`${response.status}: ${data.error}`);
console.log(JSON.stringify(data, null, 2));
