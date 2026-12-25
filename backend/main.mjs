import { readFile, writeFile, rename } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const ENDPOINT = "https://chatgpt.com/backend-api/wham/usage";
const CREDITS = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const STALE_MS = 180000;
const CHECK = "https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27";
const states = new Set(["normal","cancelled","inactive","grace","overdue","unknown"]);
const timestamp = value => typeof value === "string" ? finite(Date.parse(value)) : null;

export function subscription(raw, id, checked) {
  const entry = raw?.accounts?.[id];
  const e = entry?.entitlement;
  const unknown = { state: "unknown", checked, until: null, renew: false };
  if (!e || entry.account?.account_id !== id) return unknown;
  if (e.has_active_subscription === false) return { ...unknown, state: "inactive" };
  if (e.has_active_subscription !== true) return unknown;
  const end = timestamp(e.grace_period_end_timestamp);
  if (e.is_delinquent === true) {
    return { checked, state: end > checked ? "grace" : "overdue", until: end, renew: false };
  }
  if (e.is_delinquent !== false || end > checked || e.grace_period_id) return unknown;
  const last = entry.last_active_subscription;
  const stopped = !!e.cancels_at || (last?.subscription_id && last.subscription_id === e.subscription_id && last.will_renew === false);
  const renew = !stopped && timestamp(e.renews_at) != null;
  const until = timestamp(stopped ? e.cancels_at : e.renews_at) ?? timestamp(e.expires_at);
  if (until != null && until <= checked) return unknown;
  return { checked, state: stopped ? "cancelled" : "normal", until, renew };
}

function finite(value) {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function selectCredit(raw, now) {
  const n = raw?.available_count;
  if (!(typeof n === "number" || (typeof n === "string" && /^\d+$/.test(n))) ||
      !Number.isSafeInteger(Number(n)) || Number(n) < 0) return null;
  let count = Number(n);
  const available = [];
  for (const item of Array.isArray(raw.credits) ? raw.credits : []) {
    if (item?.status !== "available") continue;
    if (!item.expires_at) {
      available.push({ item, expiry: null });
      continue;
    }
    const value = finite(item.expires_at);
    const ms = value == null ? Date.parse(item.expires_at) : value < 1e12 ? value * 1000 : value;
    if (!Number.isFinite(new Date(ms).getTime()) || ms <= 0) continue;
    if (ms <= now) count = Math.max(0, count - 1);
    else available.push({ item, expiry: ms });
  }
  available.sort((a,b) => (a.expiry ?? Infinity) - (b.expiry ?? Infinity));
  const first = count ? available[0] : null;
  const c = first?.item;
  return { count, expiresAt: first?.expiry ?? null,
    id: typeof c?.id === "string" && c.is_supported_by_plan !== false ? c.id : null };
}

export function normalizeCredits(raw, now = Date.now()) {
  const c = selectCredit(raw, now);
  return c && { count: c.count, expiresAt: c.expiresAt };
}

export function maskEmail(value) {
  const email = String(value || "").match(/([^\s<>@]+)@([^\s<>@]+)/);
  if (!email) return null;
  const local = email[1];
  return `${local.slice(0, 2)}****${local.length > 3 ? local.slice(-2) : ""}@${email[2]}`;
}

export function normalizeUsage(raw, now = Date.now()) {
  const rate = raw?.rate_limit;
  if (!rate || typeof rate !== "object") throw new Error("官方接口未返回额度数据");
  const windows = [];
  for (const item of [rate.primary_window, rate.secondary_window]) {
    const used = finite(item?.used_percent);
    const seconds = finite(item?.limit_window_seconds);
    if (used == null || seconds == null || seconds <= 0) continue;
    const reset = finite(item.reset_at);
    const after = finite(item.reset_after_seconds);
    windows.push({
      minutes: seconds / 60,
      used: Math.max(0, Math.min(100, used)),
      remaining: Math.max(0, Math.min(100, 100 - used)),
      resetsAt: reset != null && reset > 0 ? reset * 1000 : after != null && after >= 0 ? now + after * 1000 : null,
    });
  }
  windows.sort((a, b) => a.minutes - b.minutes);
  if (!windows.length) throw new Error("官方接口未返回有效的额度窗口");
  return { windows, updatedAt: now, plan: typeof raw.plan_type === "string" ? raw.plan_type : null };
}

export function presentAccount(account, reading, error = "", now = Date.now()) {
  const windows = reading?.windows || [];
  const resetPending = windows.some(window => window.resetsAt != null && window.resetsAt <= now);
  return {
    id: account.id,
    label: account.label,
    enabled: account.enabled,
    windows,
    plan: reading?.plan || null,
    updatedAt: reading?.updatedAt || null,
    stale: !reading || !!error || now - reading.updatedAt > STALE_MS || resetPending,
    resetPending,
    error,
  };
}

export default function createBackend({ config = {}, dataDir } = {}, dependencies = {}) {
  const read = dependencies.readFile || readFile;
  const request = dependencies.fetch || globalThis.fetch;
  const now = dependencies.now || Date.now;
  const cache = new Map();
  const errors = new Map();
  const credits = new Map();
  const periods = new Map();
  let redeeming = false;
  const ticket = (account, c) => createHash("sha256").update(JSON.stringify([
    account.accountId, account.id, account.label, account.enabled, c.id, c.expiresAt, c.count
  ])).digest("hex");
  let inFlight = null;
  let lastAttempt = 0;
  const starting = new Set();
  let cacheReady, writes = Promise.resolve();
  let activeCalls = 0, idleTimer;
  const cachePath = dataDir ? join(dataDir, "quota-readings.json") : null;
  const identity = account => createHash("sha256").update(account.accountId).digest("hex");
  const binding = a => createHash("sha256").update(JSON.stringify([a.accountId, a.id, a.label])).digest("hex");
  const five = r => r?.windows.find(w => w.minutes === 300);
  const idle = r => five(r)?.used === 0 && Math.abs(five(r).resetsAt - r.updatedAt - 18000000) < 5000;
  // Codex++ 2.8.0 can wait indefinitely for a resident backend's stdio during
  // restart. Leave no resident worker: flush the reply, then exit after idle.
  // The independent ceiling also bounds shutdown during an in-flight request.
  const ceiling = dataDir ? setTimeout(() => process.exit(0), 20000).unref() : null;
  function finishCall() {
    activeCalls--;
    if (dataDir && !activeCalls) idleTimer = setTimeout(() => process.exit(0), 1000);
  }
  function loadCache() {
    return cacheReady ??= readCache();
  }
  async function readCache() {
    if (!cachePath) return;
    try {
      const saved = JSON.parse(await readFile(cachePath, "utf8"));
      if (saved.version !== 1 || !Array.isArray(saved.records)) return;
      lastAttempt = finite(saved.lastAttempt) || 0;
      for (const item of saved.records.slice(0, 100)) {
        if (!/^[a-f0-9]{64}$/.test(item.key)) continue;
        const p = item.period;
        if (states.has(p?.state) && finite(p.checked)) periods.set(item.key, {
          state: p.state, checked: finite(p.checked), until: finite(p.until), renew: p.renew === true
        });
        const c = item.credits;
        if (c && finite(c.at) && now() >= c.at && now() - c.at < 600000) {
          const expiresAt = finite(c.data?.expiresAt);
          const data = Number.isSafeInteger(c.data?.count) && c.data.count >= 0
            ? { count: c.data.count, expiresAt } : null;
          if (data && data.count && !Object.hasOwn(c.data, "ticket")) continue;
          if (data) data.ticket = /^[a-f0-9]{64}$/.test(c.data.ticket) ? c.data.ticket : null;
          credits.set(item.key, { at: c.at, data });
        }
        if (typeof item.error === "string") errors.set(item.key, item.error.slice(0, 180));
        const reading = item.reading;
        if (!reading || !finite(reading.updatedAt) || !Array.isArray(reading.windows)) continue;
        const windows = reading.windows.slice(0, 16).flatMap(window => {
          const minutes = finite(window.minutes), used = finite(window.used);
          if (minutes == null || minutes <= 0 || used == null) return [];
          const clamped = Math.max(0, Math.min(100, used));
          return [{ minutes, used: clamped, remaining: 100 - clamped, resetsAt: finite(window.resetsAt) }];
        });
        if (windows.length) cache.set(item.key, { windows, updatedAt: reading.updatedAt, plan: typeof reading.plan === "string" ? reading.plan.slice(0, 40) : null });
      }
    } catch { /* Missing or damaged non-secret cache: query fresh readings. */ }
  }
  function saveCache(accounts) {
    // Only disk writes share a queue; account requests run independently.
    writes = writes.then(() => writeCache(accounts));
    return writes;
  }
  async function writeCache(accounts) {
    if (!cachePath) return;
    const payload = { version: 1, lastAttempt, records: accounts.map(account => {
      const key = identity(account);
      return { key, reading: cache.get(key) || null, error: errors.get(key) || "", credits: credits.get(key), period: periods.get(key) };
    }) };
    // No tokens, raw API responses, email addresses or official account IDs.
    const temporary = `${cachePath}.${process.pid}.tmp`;
    try { await writeFile(temporary, JSON.stringify(payload), { mode: 0o600 }); await rename(temporary, cachePath); }
    catch { /* A cache write failure must not prevent a quota reply or exit. */ }
  }

  async function loadAccounts() {
    const file = String(config.gatewayFile || "").trim() || join(process.env.CODEX_PLUS_STATE_DIR || join(homedir(), ".codex-session-delete"), "gateway.json");
    let gateway;
    try { gateway = JSON.parse(await read(file, "utf8")); }
    catch { throw new Error("无法读取 Codex++ 供应商池，请检查供应商池文件设置"); }
    const accounts = [];
    const seen = new Set();
    const providers = gateway.providers || [];
    const excluded = new Set(gateway.bindings?.codex?.poolExclude ?? []);
    const enabled = p => p.enabled !== false && !excluded.has(p.relay?.id);
    for (const provider of providers) {
      if (!enabled(provider)) continue;
      const relay = provider.relay || {};
      let auth;
      try { auth = typeof relay.authContents === "string" ? JSON.parse(relay.authContents || "{}") : relay.authContents; }
      catch { continue; }
      if (auth?.auth_mode !== "chatgpt" && provider.source !== "login:chatgpt") continue;
      const tokens = auth?.tokens;
      if (typeof tokens?.access_token !== "string" || !tokens.access_token || typeof tokens.account_id !== "string" || !tokens.account_id) continue;
      if (seen.has(tokens.account_id)) continue;
      seen.add(tokens.account_id);
      const label = maskEmail(relay.name) || `ChatGPT 账号 ${accounts.length + 1}`;
      accounts.push({
        id: String(relay.id), label, enabled: true, idToken: tokens.id_token,
        token: tokens.access_token, accountId: tokens.account_id,
      });
    }
    return { accounts };
  }

  function get(account, url, timeout) {
    return request(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${account.token}`, "ChatGPT-Account-Id": account.accountId, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
  }

  async function querySubscription(account) {
    let raw;
    try {
      const response = await get(account, CHECK, 6000);
      if (response.ok) raw = await response.json();
    } catch { /* Keep billing failures independent of usage. */ }
    periods.set(identity(account), subscription(raw, account.accountId, now()));
  }

  async function queryCredits(account) {
    let data = null;
    try {
      const response = await get(account, CREDITS, 5000);
      if (response.ok) {
        const c = selectCredit(await response.json(), now());
        if (c) data = { count: c.count, expiresAt: c.expiresAt, ticket: c.id ? ticket(account, c) : null };
      }
    } catch { /* A missing credit count must not invalidate quota windows. */ }
    credits.set(identity(account), { at: now(), data });
  }

  async function query(account, timeout = 12000) {
    const identityKey = identity(account);
    try {
      const response = await get(account, ENDPOINT, timeout);
      if (!response.ok) {
        const messages = {
          401: "登录已过期，请在 Codex++ 供应商池中重新登录后刷新",
          403: "官方接口拒绝访问，请检查网络或账号权限",
          429: "查询过于频繁，请稍后刷新",
        };
        throw new Error(messages[response.status] || `额度查询失败：HTTP ${response.status}`);
      }
      const reading = normalizeUsage(await response.json(), now());
      cache.set(identityKey, reading);
      errors.delete(identityKey);
      return presentAccount(account, reading, "", now());
    } catch (error) {
      // Never return headers, response bodies, tokens, or arbitrary network error text.
      const safe = /^(官方接口|登录已过期|查询过于频繁|额度查询失败)/.test(error.message || "")
        ? error.message : error.name === "TimeoutError" || error.name === "AbortError" ? "查询超时，保留上次读数" : "无法连接官方额度接口，请检查网络后刷新";
      errors.set(identityKey, safe);
      return presentAccount(account, cache.get(identityKey), safe, now());
    }
  }

  async function receivedText(body) {
    const decoder = new TextDecoder();
    const nonempty = value => typeof value === "string" && !!value.trim();
    function hasText(line) {
      if (!line.startsWith("data:")) return false;
      let event;
      try { event = JSON.parse(line.slice(5)); } catch { return false; }
      if (event?.type === "response.output_text.delta") return nonempty(event.delta);
      if (event?.type === "response.output_text.done") return nonempty(event.text);
      if (event?.type !== "response.completed") return false;
      return event.response?.output?.some(item => item?.role === "assistant" &&
        item.content?.some(part => part?.type === "output_text" && nonempty(part.text))) ?? false;
    }
    let tail = "";
    for await (const chunk of body) {
      const lines = (tail + decoder.decode(chunk, { stream: true })).split("\n");
      tail = lines.pop();
      if (lines.some(hasText)) return true;
    }
    return hasText(tail + decoder.decode());
  }

  return {
    async startFive(params = {}) {
      if (redeeming || inFlight || !params.binding) return { message: "正在更新，未发送。" };
      if (starting.has(params.id)) return { message: "此账号正在启动，未重复发送。" };
      starting.add(params.id);
      ceiling?.refresh();
      clearTimeout(idleTimer);
      activeCalls++;
      let attempted = false;
      try {
        await loadCache();
        const { accounts } = await loadAccounts();
        const a = accounts.find(x => x.enabled && x.id === params.id && binding(x) === params.binding);
        if (!a) return { message: "账号已变化或停用，未发送。" };
        const previous = cache.get(identity(a));
        if (!idle(previous) || now() < previous.updatedAt || now() - previous.updatedAt > STALE_MS)
          return { message: "请等待读数更新，未发送。" };
        // A fixed reset can still round to 100%. Require a moving deadline.
        const delay = 3500 - (now() - previous.updatedAt);
        if (delay > 0) await wait(delay);
        const before = await query(a, 4000);
        if (before.stale || !idle(before) || five(before).resetsAt - five(previous).resetsAt < 2000 ||
            before.windows.some(w => w.remaining <= 0)) {
          await saveCache(accounts);
          return { message: "窗口已启动或无法确认空闲，未发送。" };
        }
        await saveCache(accounts);
        attempted = true;
        const res = await request("https://chatgpt.com/backend-api/codex/responses", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
          headers: { Authorization: `Bearer ${a.token}`, "ChatGPT-Account-Id": a.accountId,
            "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({ model: "gpt-6-luna", reasoning: { effort: "none" },
            instructions: "Reply only OK.", store: false, stream: true,
            input: [{ role: "user", content: [{ type: "input_text", text: "Hi, reply OK only." }] }] })
        });
        if (!res.ok) return { message: `请求未成功（HTTP ${res.status}），未重试。` };
        if (!await receivedText(res.body)) return { message: "未收到文字回复，未重试。" };
        return { replied: true, message: "已收到回复。" };
      } catch {
        return { message: attempted ? "结果未知，未重试。" : "无法核对账号，未发送。" };
      } finally { starting.delete(params.id); finishCall(); }
    },
    async redeem(params = {}) {
      if (redeeming || starting.size || inFlight || params.confirmed !== true || !params.ticket)
        return { message: "未提交，请刷新后重新确认。" };
      clearTimeout(idleTimer);
      activeCalls++;
      redeeming = true;
      let sent = false;
      try {
        await loadCache();
        const { accounts } = await loadAccounts();
        const account = accounts.find(a => a.id === params.id);
        if (!account) return { message: "账号已变更，未使用重置券。" };
        const key = identity(account);
        const response = await get(account, CREDITS, 5000);
        if (!response.ok) return { message: "无法核对重置券，未提交。" };
        const c = selectCredit(await response.json(), now());
        credits.delete(key);
        lastAttempt = 0;
        await saveCache(accounts);
        if (!c?.id || ticket(account, c) !== params.ticket || (c.expiresAt && c.expiresAt <= now()))
          return { message: "账号或券已变化，未提交。请刷新后重新确认。" };
        const options = {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
          headers: { Authorization: `Bearer ${account.token}`, "ChatGPT-Account-Id": account.accountId,
            "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ credit_id: c.id, redeem_request_id: randomUUID() }),
        };
        sent = true;
        const result = await request(`${CREDITS}/consume`, options);
        const { code } = await result.json();
        if (result.ok && code === "reset") return { message: "已使用 1 张重置券，额度已重置。" };
        if (code === "nothing_to_reset") return { message: "当前额度无需重置。" };
        if (code === "already_redeemed") return { message: "这张券已被使用。" };
        if (code === "expired") return { message: "这张券已过期。" };
        return { message: "未确认兑换结果，请先核对券数和额度，勿重复提交。" };
      } catch {
        return { message: sent ? "兑换结果未知，请先核对券数和额度，勿重复提交。" : "核对失败，未提交。" };
      } finally { redeeming = false; finishCall(); }
    },
    async snapshot(params = {}) {
      if (redeeming) throw new Error("正在使用重置券");
      if (starting.size) throw new Error("正在启动 5H，请稍后刷新");
      clearTimeout(idleTimer);
      activeCalls++;
      try {
        if (!inFlight) inFlight = (async () => {
          await loadCache();
          const { accounts } = await loadAccounts();
          const checks = (params.daily || params.force || params.includeSubscription) ? accounts.filter(a => {
            const p = periods.get(identity(a));
            if (!p || now() < p.checked || (p.until > p.checked && p.until <= now())) return true;
            return now() - p.checked >= (params.force ? 15000 : p.state === "unknown" ? 180000 : 900000);
          }) : [];
          const seconds = Math.min(600, Math.max(60, Number(config.refreshSeconds) || 60));
          const interval = params.force === true ? 15000 : seconds * 1000;
          const reuse = lastAttempt && now() - lastAttempt < interval && accounts.every(account => cache.has(identity(account)) || errors.has(identity(account)));
          if (!reuse) lastAttempt = now();
          const active = new Set(accounts.map(identity));
          for (const key of cache.keys()) if (!active.has(key)) cache.delete(key);
          for (const key of errors.keys()) if (!active.has(key)) errors.delete(key);
          for (const key of credits.keys()) if (!active.has(key)) credits.delete(key);
          const pending = params.includeCredits ? accounts.filter(account => {
            const c = credits.get(identity(account));
            return !c || now() - c.at >= (c.data ? interval : 15000) ||
              (c.data?.expiresAt && c.data.expiresAt <= now());
          }) : [];
          // Never pass the array index as query's optional timeout.
          await Promise.all([...checks.map(querySubscription), ...pending.map(queryCredits), ...(reuse ? [] : accounts.map(account => query(account)))]);
          const result = { accounts: accounts.map(account => {
            const key = identity(account);
            const row = presentAccount(account, cache.get(key), errors.get(key) || "", now());
            if (account.enabled && !row.stale && idle(row) && row.windows.every(w => w.remaining > 0))
              row.startBinding = binding(account);
            row.period = periods.get(key) ?? null;
            try {
              const payload = JSON.parse(Buffer.from(account.idToken.split(".")[1], "base64url").toString());
              const email = maskEmail(payload.email);
              if (payload["https://api.openai.com/auth"]?.chatgpt_account_id === account.accountId &&
                  email && account.label.includes("@") && email.toLowerCase() !== account.label.toLowerCase())
                row.mismatch = true;
            } catch { /* Optional display hint only. */ }
            if (params.includeCredits) row.credits = credits.get(key)?.data ?? null;
            return row;
          }), checkedAt: lastAttempt };
          if (checks.length || !reuse || pending.length) await saveCache(accounts);
          return result;
        })().finally(() => { inFlight = null; });
        return await inFlight;
      } finally { finishCall(); }
    },
  };
}
