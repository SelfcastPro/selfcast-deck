import { deploymentEnv } from "./deployment.mjs";
import { createHash } from "node:crypto";
import { composeClientMail } from "./client-mail.mjs";
import { getStore } from "./store.mjs";
import {
  COOKIE,
  authConfigured,
  hashPassword,
  identity,
  issueSession,
  safeEqual,
  sameOrigin,
  verifyPassword,
} from "./auth.mjs";
import {
  Problem,
  ingest,
  submit,
  revise,
  archive,
  decide,
  executeTransition,
  view,
  prepare,
  instruction,
  saveTalentSelection,
  markReviewed,
  reviewActivity,
  reviewActivityHash,
} from "./domain.mjs";

export function createHandler({
  storeProvider = getStore,
  env = deploymentEnv(process.env),
} = {}) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const reply = (status, data) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, "http://local");
      const action = url.searchParams.get("action") || "state";
      if (!["GET", "POST"].includes(req.method)) {
        res.setHeader("Allow", "GET, POST");
        return reply(405, { error: "Method not allowed." });
      }
      if (!authConfigured(env))
        return reply(503, {
          code: "setup_required",
          error: "Casting Admin is awaiting personal login and database setup.",
        });
      let actor = identity(req, env);
      if (
        req.method === "POST" &&
        actor?.role !== "worker" &&
        !sameOrigin(req, env)
      )
        return reply(403, {
          code: "origin_denied",
          error: "This action must originate from your workspace.",
        });
      const mutationActions = [
        "initialize",
        "login",
        "logout",
        "ingest",
        "submit",
        "revise",
        "archive",
        "decision",
        "execution",
        "prepare",
        "instruction",
        "selection",
        "review",
      ];
      if (mutationActions.includes(action) && req.method !== "POST")
        return reply(405, { error: "This action requires POST." });
      if (!["login", "logout", "initialize"].includes(action) && !actor)
        return reply(401, {
          code: "login_required",
          error: "Log in to open your workspace.",
        });
      let body = {};
      if (req.method === "POST") {
        if (!req.headers["content-type"]?.includes("application/json"))
          return reply(415, { error: "Expected JSON." });
        if (req.body !== undefined)
          body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
        else {
          let raw = "";
          for await (const chunk of req) {
            raw += chunk;
            if (Buffer.byteLength(raw) > 3000000)
              throw new Problem(413, "too_large", "The import is too large.");
          }
          body = raw ? JSON.parse(raw) : {};
        }
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Buffer.byteLength(JSON.stringify(body)) > 3000000
        )
          throw new Problem(400, "invalid_body", "Invalid request.");
      }
      if (action === "logout") {
        res.setHeader(
          "Set-Cookie",
          `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${env.NODE_ENV === "production" ? "; Secure" : ""}`,
        );
        return reply(200, { ok: true });
      }
      if (action === "initialize") {
        if (actor?.role === "worker")
          return reply(403, {
            code: "human_setup_only",
            error: "Codex cannot create or change your personal login.",
          });
        if (
          env.CASTING_ADMIN_PASSWORD_HASH ||
          typeof body.setupToken !== "string" ||
          body.setupToken.length > 256 ||
          !safeEqual(
            createHash("sha256").update(body.setupToken).digest("hex"),
            env.CASTING_RECOVERY_SETUP_TOKEN_HASH || env.CASTING_SETUP_TOKEN_HASH,
          )
        )
          return reply(401, {
            code: "invalid_setup",
            error: "The setup link is not valid.",
          });
        if (!(Date.parse(env.CASTING_RECOVERY_SETUP_EXPIRES_AT || env.CASTING_SETUP_EXPIRES_AT) > Date.now()))
          return reply(410, {
            code: "setup_expired",
            error: "The setup link has expired. Request a new setup link.",
          });
        const email = String(body.email || "")
          .trim()
          .toLowerCase();
        if (!safeEqual(email, env.CASTING_ADMIN_EMAIL.toLowerCase()))
          return reply(400, {
            error: "Use your approved Selfcast email address.",
          });
        if (
          typeof body.password !== "string" ||
          body.password.length < 12 ||
          body.password.length > 256
        )
          return reply(400, {
            error: "Choose a password with 12–256 characters.",
          });
        const passwordHash = hashPassword(body.password);
        const setupStore = await storeProvider();
        const created = await setupStore.transact((state) => {
          if (state.personalAdmin) return { result: false };
          state.personalAdmin = {
            email,
            passwordHash,
            createdAt: new Date().toISOString(),
          };
          return {
            result: true,
            events: [
              {
                productionId: "*auth",
                at: state.personalAdmin.createdAt,
                actor: email,
                kind: "admin_initialized",
                payload: { email },
              },
            ],
          };
        });
        if (!created)
          return reply(409, {
            code: "already_initialized",
            error: "Your access is already set up. Log in with your password.",
          });
        res.setHeader(
          "Set-Cookie",
          `${COOKIE}=${issueSession(env.CASTING_ADMIN_EMAIL, env)}; Path=/; Max-Age=604800; HttpOnly; SameSite=Strict${env.NODE_ENV === "production" ? "; Secure" : ""}`,
        );
        return reply(200, { ok: true });
      }
      const store = await storeProvider();
      if (action === "login") {
        const key = createHash("sha256")
          .update(
            String(
              req.headers["x-forwarded-for"] ||
                req.socket?.remoteAddress ||
                "local",
            ) +
              "|" +
              String(body.email || "").toLowerCase(),
          )
          .digest("hex");
        const result = await store.transact((state) => {
          const now = Date.now();
          state.authFailures ||= {};
          const prior = state.authFailures[key];
          if (prior?.until > now && prior.attempts >= 5)
            return { result: { limited: true }, events: [] };
          const ok =
            safeEqual(
              String(body.email || "")
                .trim()
                .toLowerCase(),
              env.CASTING_ADMIN_EMAIL.toLowerCase(),
            ) &&
            typeof body.password === "string" &&
            body.password.length <= 1024 &&
            verifyPassword(
              body.password,
              env.CASTING_ADMIN_PASSWORD_HASH ||
                (state.personalAdmin?.email ===
                env.CASTING_ADMIN_EMAIL.toLowerCase()
                  ? state.personalAdmin.passwordHash
                  : null),
            );
          if (ok) delete state.authFailures[key];
          else
            state.authFailures[key] = {
              attempts: prior?.until > now ? prior.attempts + 1 : 1,
              until: now + 15 * 60000,
            };
          for (const [k, v] of Object.entries(state.authFailures))
            if (v.until < now) delete state.authFailures[k];
          return {
            result: { ok },
            events: [
              {
                productionId: "*auth",
                at: new Date().toISOString(),
                actor: ok ? env.CASTING_ADMIN_EMAIL : "anonymous",
                kind: ok ? "login" : "login_failed",
                payload: { key },
              },
            ],
          };
        });
        if (result.limited)
          return reply(429, {
            error: "Too many attempts. Try again in 15 minutes.",
          });
        if (!result.ok)
          return reply(401, { error: "Incorrect email or password." });
        res.setHeader(
          "Set-Cookie",
          `${COOKIE}=${issueSession(env.CASTING_ADMIN_EMAIL, env)}; Path=/; Max-Age=604800; HttpOnly; SameSite=Strict${env.NODE_ENV === "production" ? "; Secure" : ""}`,
        );
        return reply(200, { ok: true });
      }
      if (action === "state") {
        if (req.method !== "GET") return reply(405, { error: "Use GET." });
        return reply(200, {
          ...view(await store.read(), store.kind),
          viewer: { name: actor.name, role: actor.role },
          environment: env.VERCEL ? "hosted" : "local",
          executionConnected: env.CASTING_ALLOW_EXECUTION === "true",
        });
      }
      if (action === "email_preview") {
        if (req.method !== "GET") return reply(405, { error: "Use GET." });
        const state = await store.read(),
          id = url.searchParams.get("id");
        const packet = Object.hasOwn(state.requests, id)
          ? state.requests[id]
          : null;
        if (
          !packet ||
          packet.type !== "customer_email" ||
          !packet.payload.emailPresentation
        )
          return reply(404, { error: "No visual email prepared." });
        if (String(packet.revision) !== url.searchParams.get("revision"))
          return reply(409, {
            error:
              "This email changed. Refresh the case to see the latest revision.",
          });
        const composed = composeClientMail(packet.payload.emailPresentation);
        if (
          composed.html !== packet.payload.emailHtml ||
          composed.text !== packet.payload.body
        )
          return reply(409, {
            error: "Prepare an updated preview before reviewing this email.",
          });
        let html = packet.payload.emailHtml.replaceAll(
          "cid:selfcast-logo-v1",
          "/admin/casting/selfcast-logo.png",
        );
        for (const a of composed.attachments.filter((a) => a.mediaId)) {
          if (!Object.hasOwn(state.media || {}, a.mediaId))
            return reply(409, { error: "A selected portrait is unavailable." });
          html = html.replaceAll(
            "cid:" + a.cid,
            "/api/casting-admin?action=media&amp;id=" + a.mediaId,
          );
        }
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Frame-Options", "SAMEORIGIN");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
        );
        res.statusCode = 200;
        return res.end(html);
      }
      if (action === "media") {
        if (req.method !== "GET") return reply(405, { error: "Use GET." });
        const id = url.searchParams.get("id");
        if (!/^[a-f0-9]{64}$/.test(id || ""))
          return reply(404, { error: "Image not found." });
        const media = store.getMedia
          ? await store.getMedia(id)
          : (await store.read()).media?.[id];
        if (!media) return reply(404, { error: "Image not found." });
        res.setHeader("Content-Type", media.contentType);
        res.statusCode = 200;
        return res.end(Buffer.from(media.base64, "base64"));
      }
      if (action === "history") {
        if (req.method !== "GET") return reply(405, { error: "Use GET." });
        const id = url.searchParams.get("id");
        const state = await store.read();
        if (!Object.hasOwn(state.productions, id))
          return reply(404, { error: "Production not found." });
        return reply(200, {
          events: await store.history(
            id,
            url.searchParams.get("before") || "9999",
          ),
        });
      }
      const operations = {
        selection: saveTalentSelection,
        review: markReviewed,
        prepare,
        instruction,
        ingest,
        submit,
        revise,
        archive,
        decision: decide,
        execution: (s, b, a) =>
          executeTransition(s, b, a, env.CASTING_ALLOW_EXECUTION === "true"),
      };
      if (!operations[action])
        return reply(404, { error: "Action not found." });
      const response = await store.transact((state) => {
        const productionId = ["revise", "decision", "execution"].includes(
          action,
        )
          ? state.requests[body.id]?.productionId
          : action === "archive"
            ? body.id
            : body.productionId;
        const track =
          actor.role === "admin" &&
          [
            "instruction",
            "selection",
            "revise",
            "decision",
            "archive",
          ].includes(action) &&
          productionId &&
          Object.hasOwn(state.productions, productionId) &&
          body.reviewActivityHash === reviewActivityHash(state, productionId);
        const operation = operations[action](state, body, actor);
        if (track) {
          const reviewed = markReviewed(
            state,
            {
              productionId,
              expectedActivityHash: reviewActivityHash(state, productionId),
            },
            actor,
          );
          operation.events.push(...reviewed.events);
        }
        return {
          result: {
            result: operation.result,
            reviewActivity:
              productionId && Object.hasOwn(state.productions, productionId)
                ? { [productionId]: reviewActivity(state, productionId) }
                : {},
          },
          events: operation.events,
        };
      });
      return reply(200, { ok: true, ...response });
    } catch (e) {
      if (e instanceof SyntaxError)
        return reply(400, {
          code: "invalid_json",
          error: "Could not read the data.",
        });
      if (e.status) return reply(e.status, { code: e.code, error: e.message });
      console.error("Casting Admin request failed:", e.code || e.name);
      return reply(500, {
        code: "server_error",
        error:
          "Could not save or retrieve data. Try again; the packet has not been marked as executed.",
      });
    }
  };
}
export default createHandler();
