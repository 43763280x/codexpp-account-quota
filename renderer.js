(() => {
  "use strict";
  if (window.top !== window || !/^app:\/\/-\//.test(location.href) || new URL(location.href).searchParams.get("initialRoute") === "/avatar-overlay") return;
  codexPlus.extension((ctx) => {
    const ID = "codexpp-account-quota";
    const panelWidth = 980;
    let dialog = null, submitting = false, feedback = null;
    let snapshot = { accounts: [] }, loading = false, error = "", open = false, anchor = null;
    const subscribers = new Set();
    const css = document.createElement("style");
    css.id = `${ID}-style`;
    css.dataset.codexPlusExt = ctx.id;
    css.textContent = `
      .${ID}-chips{position:fixed;z-index:2147482900;display:flex;align-items:center;gap:6px;width:max-content;overflow:hidden;color:var(--codex-plus-text,var(--color-text-foreground,#202020));font:12px/1.3 system-ui,sans-serif;-webkit-app-region:no-drag}
      .${ID}-chips[hidden]{display:none}
      .${ID}-chip{height:26px;flex:none;padding:0 9px;border:1px solid var(--codex-plus-border,rgba(127,127,127,.24));border-radius:8px;background:var(--color-background-control,rgba(127,127,127,.065));color:inherit;white-space:nowrap;font:inherit;font-size:12px;cursor:pointer;display:flex;align-items:center;gap:6px;-webkit-app-region:no-drag}
      .${ID}-chips .compact-summary{display:none}
      .${ID}-chips[data-mode=compact] .account-label{display:none}
      .${ID}-chips[data-mode=collapsed] .${ID}-chip{display:none}
      .${ID}-chips[data-mode=collapsed] .compact-summary{display:flex}
      .${ID}-chip:hover{background:var(--color-background-control-hover,rgba(127,127,127,.13))}
      .${ID}-chip:focus-visible,#${ID}-panel button:focus-visible{outline:2px solid #4090e8;outline-offset:2px}
      .${ID}-dot{width:6px;height:6px;border-radius:50%;background:#28ae77;flex:none}
      .${ID}-dot[data-level=low]{background:#e4a135}.${ID}-dot[data-level=critical]{background:#dc5353}.${ID}-dot[data-level=unknown]{background:#90949c}
      #${ID}-panel{position:fixed;z-index:2147483000;width:${panelWidth}px;max-width:calc(100vw - 28px);max-height:calc(100vh - 90px);overflow:auto;box-sizing:border-box;padding:18px;border-radius:15px;border:1px solid var(--codex-plus-border,rgba(127,127,127,.24));background:var(--codex-plus-bg-elevated,var(--color-background-surface,#fff));color:var(--codex-plus-text,var(--color-text-foreground,#202020));box-shadow:0 14px 50px #0002;font:13px/1.5 system-ui,sans-serif;-webkit-app-region:no-drag}
      #${ID}-panel[hidden]{display:none}#${ID}-panel *{box-sizing:border-box}
      #${ID}-panel header{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 12px}#${ID}-panel h2{margin:0 auto 0 0;font-size:15px;font-weight:650}
      #${ID}-panel button{border:1px solid var(--codex-plus-border,#8884);border-radius:7px;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:4px 9px}
      #${ID}-panel button:disabled{opacity:.5;cursor:wait}
      #${ID}-panel .reset-credits{margin-top:9px;align-items:center;gap:6px}
      #${ID}-panel .reset-credits button{font-size:12px;padding:3px 7px}
      #${ID}-panel dialog{margin:auto;padding:21px;width:min(370px,90vw);border:1px solid #8884;border-radius:14px;color:inherit;background:inherit;box-shadow:0 18px 60px #0003}
      #${ID}-panel dialog::backdrop{background:#0005}
      #${ID}-panel dialog p{margin:10px 0;overflow-wrap:anywhere}
      #${ID}-panel dialog div{display:flex;gap:10px;justify-content:flex-end;margin-top:18px}
      #${ID}-panel dialog button:last-child{background:#b43827;color:white}
      #${ID}-panel article{border:1px solid var(--codex-plus-border,#8884);border-radius:11px;padding:13px;margin:10px 0}
      #${ID}-panel h3{margin:0 0 3px;font-size:13px;overflow-wrap:anywhere}#${ID}-panel .meta{font-size:11px;opacity:.65}
      #${ID}-panel .window{margin-top:13px}#${ID}-panel .summary{display:flex;justify-content:space-between;gap:12px}#${ID}-panel .value{font-weight:650;font-variant-numeric:tabular-nums}
      #${ID}-panel .reset-countdown{font-weight:600;font-variant-numeric:tabular-nums}
      #${ID}-panel .accounts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(290px,100%),1fr));gap:10px;margin-top:14px}
      #${ID}-panel .accounts article{margin:0;border-radius:8px;display:grid;grid-row:span 5;grid-template-rows:subgrid;grid-template-columns:minmax(0,1fr);row-gap:0}
      #${ID}-panel .accounts .summary{align-items:center;min-height:22px}
      #${ID}-panel .accounts .reset-credits{min-height:26px}
      #${ID}-panel .track{height:5px;overflow:hidden;background:#8883;border-radius:8px;margin:6px 0}#${ID}-panel .fill{height:100%;border-radius:8px;background:#28ae77}#${ID}-panel .fill[data-level=low]{background:#e4a135}#${ID}-panel .fill[data-level=critical]{background:#dc5353}
      #${ID}-panel .notice{font-size:12px;color:#b97924;margin-top:8px;overflow-wrap:anywhere}#${ID}-panel footer{font-size:11px;opacity:.65;margin-top:13px}#${ID}-panel .empty{padding:12px 0}
    `;
    document.head.append(css);
    const panel = document.createElement("section");
    panel.id = `${ID}-panel`;
    panel.dataset.codexPlusExt = ctx.id;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "账号额度详情");
    panel.hidden = true;
    document.body.append(panel);
    ctx.effect(() => () => { css.remove(); panel.remove(); subscribers.clear(); });

    const el = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    };
    const pct = value => `${Math.round(value)}%`;
    const label = minutes => minutes === 300 ? "5 小时" : minutes === 10080 ? "每周" : minutes === 1440 ? "每天" : `${Math.round(minutes / 60)} 小时`;
    const shortLabel = minutes => minutes === 300 ? "5h" : minutes === 10080 ? "周" : `${Math.round(minutes / 60)}h`;
    const level = (account) => account.stale || !account.windows.length ? "unknown" : account.windows.some(w => w.remaining <= 10) ? "critical" : account.windows.some(w => w.remaining <= 25) ? "low" : "ok";
    const fullTime = value => value ? new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "接口未提供";
    const pad = value => String(value).padStart(2, "0");
    const localResetTime = date => `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    function resetCountdown(resetsAt, now) {
      if (!Number.isFinite(resetsAt) || resetsAt <= 0) return "重置时间未知";
      const remaining = resetsAt - now;
      if (remaining <= 0) return "已到重置时间，等待更新";
      const minutes = Math.floor(remaining / 60000);
      if (!minutes) return "不到 1min 后重置";
      const days = Math.floor(minutes / 1440);
      const hours = Math.floor(minutes / 60) % 24;
      const mins = minutes % 60;
      return `${days ? `${days}天` : ""}${hours ? `${hours}h` : ""}${mins ? `${mins}min` : ""} 后重置`;
    }
    function updateCountdowns() {
      if (!open || document.hidden) return;
      const now = Date.now();
      for (const countdown of panel.querySelectorAll("[data-reset-at]")) {
        const text = resetCountdown(Number(countdown.dataset.resetAt), now);
        if (countdown.textContent !== text) countdown.textContent = text;
      }
    }
    function position() {
      const rect = anchor?.isConnected ? anchor.getBoundingClientRect() : { right: innerWidth - 100, bottom: 48 };
      panel.style.right = `${Math.max(14, Math.min(innerWidth - Math.min(panelWidth, innerWidth - 28) - 14, innerWidth - rect.right))}px`;
      const top = Math.min(Math.max(42, rect.bottom + 8), Math.max(42, innerHeight - 150));
      panel.style.top = `${top}px`;
      panel.style.maxHeight = `${Math.max(100, innerHeight - top - 14)}px`;
    }
    function close() {
      if (!open) return;
      dialog?.close();
      open = false; panel.hidden = true;
      for (const update of subscribers) update();
    }
    function show(button = null) {
      anchor = button; open = true; panel.hidden = false;
      position();
      button?.setAttribute("aria-expanded", "true");
      renderPanel();
    }
    function toggle(button) {
      if (open) close();
      else show(button);
    }
    const starts = new Map();
    const sending = new Set();
    let refreshDue = false;
    function finishStart(id, message) {
      const state = { message };
      starts.set(id, state);
      setTimeout(() => {
        if (ctx.disposed || starts.get(id) !== state) return;
        starts.delete(id);
        renderPanel();
      }, 5000);
    }
    async function startFive(account) {
      if (loading || submitting || dialog || starts.has(account.id) || !account.startBinding) return;
      const id = account.id;
      sending.add(id);
      starts.set(id, { message: "正在核对并发送…" });
      renderPanel();
      try {
        const result = await ctx.backend.call("startFive", { id, binding: account.startBinding });
        if (result.replied) delete account.startBinding;
        finishStart(id, result.message);
      } catch {
        finishStart(id, "结果未知，未重试。");
      } finally {
        sending.delete(id);
        if (!sending.size && refreshDue) {
          refreshDue = false;
          void refresh(false);
        } else renderPanel();
      }
    }
    function confirmCredit(account) {
      if (dialog || submitting || sending.size || loading || !account.credits?.ticket) return;
      const box = dialog = el("dialog");
      box.setAttribute("aria-label", "确认使用重置券");
      const cancel = el("button", "", "取消");
      const confirm = el("button", "", "确认使用 1 张");
      cancel.type = confirm.type = "button";
      cancel.autofocus = true;
      confirm.disabled = true;
      const actions = el("div");
      actions.append(cancel, confirm);
      box.append(el("h2", "", "确认使用重置券？"),
        el("p", "value", account.label + (account.enabled ? "" : "（供应商已停用）")),
        el("p", "", account.windows.map(w => `${label(w.minutes)}剩余 ${pct(w.remaining)}`).join(" · ")),
        el("p", "", account.credits.expiresAt ? `所选券到期：${localResetTime(new Date(account.credits.expiresAt))}（本机时间）` : "券到期时间未知"),
        el("p", "", "将消耗此账号的 1 张重置券，立即重置额度。使用后无法撤销。"), actions);
      panel.append(box);
      const delay = setTimeout(() => { if (box.open) confirm.disabled = false; }, 650);
      box.onclose = () => { clearTimeout(delay); box.remove(); dialog = null; renderPanel(); };
      cancel.onclick = () => box.close();
      confirm.onclick = async event => {
        if (!event.isTrusted || confirm.disabled || submitting || !box.open || ctx.disposed) return;
        confirm.disabled = true;
        submitting = true;
        const closed = new Promise(resolve => box.addEventListener("close", resolve, { once: true }));
        box.close();
        feedback = { id: account.id, message: "正在核对并使用重置券…" };
        await closed;
        if (ctx.disposed) return;
        try {
          const result = await ctx.backend.call("redeem", { id: account.id, ticket: account.credits.ticket, confirmed: true });
          feedback.message = result.message;
        } catch {
          feedback.message = "未确认兑换结果，请核对券数和额度，勿重复提交。";
        } finally {
          submitting = false;
          account.credits = null;
          if (!ctx.disposed) void refresh(true);
        }
      };
      box.showModal();
      cancel.focus();
    }
    const bjDate = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    });
    function appendPeriod(card, account) {
      const p = account.period;
      const now = Date.now();
      const expired = p?.until != null && p.until <= now;
      const state = !p?.checked || now - p.checked > 1200000 || now < p.checked ||
        (expired && p.state !== "overdue") ? "unknown" : p.state;
      const labels = {
        normal: ["订阅正常", "#199e71"], cancelled: ["已关闭续费", "#c98516"],
        grace: ["付款逾期 · 宽限期", "#a073dc"], overdue: ["付款逾期 · 请检查付款方式", "#df5555"],
        inactive: ["无有效订阅", "inherit"], unknown: ["续费状态待确认", "inherit"]
      };
      const [label, color] = labels[state] || labels.unknown;
      const minutes = Math.ceil((p?.until - now) / 60000);
      const hours = Math.floor(minutes / 60);
      const duration = hours >= 24 ? Math.floor(hours / 24) + "天" + hours % 24 + "小时" :
        hours ? hours + "小时" + minutes % 60 + "分钟" : minutes + "分钟";
      const countdown = ["normal", "cancelled", "grace"].includes(state) && minutes > 0;
      const line = el("div", "", label + (countdown ? " · 剩余 " + duration : ""));
      line.style.cssText = "font-size:12px;font-weight:600;margin-top:6px";
      line.style.color = state === "normal" && countdown && hours < 168 ? (hours < 72 ? "#df5555" : "#c98516") : color;
      if (p?.checked) line.title = "订阅核验于 " + bjDate.format(p.checked) + "（北京）";
      card.append(line);
      if (p?.until && state !== "unknown") {
        const title = state === "grace" ? "宽限截止" : state === "overdue" ? "宽限已结束" : p.renew ? "预计续费" : "权益截止";
        card.append(el("div", "meta", title + " " + bjDate.format(p.until) + "（北京）"));
      }
      if (state === "grace") card.append(el("div", "meta", "请在 ChatGPT 检查付款方式"));
    }
    function renderPanel() {
      if (!open || ctx.disposed || dialog) return;
      const now = Date.now();
      const focusedAction = panel.contains(document.activeElement) ? document.activeElement.dataset.action : null;
      const header = el("header");
      const refreshButton = el("button", "", loading ? "刷新中…" : "刷新");
      refreshButton.type = "button"; refreshButton.dataset.action = "refresh";
      refreshButton.disabled = loading || submitting || sending.size > 0;
      refreshButton.addEventListener("click", () => void refresh(true));
      const closeButton = el("button", "", "×");
      closeButton.type = "button"; closeButton.dataset.action = "close";
      closeButton.setAttribute("aria-label", "关闭额度详情");
      closeButton.addEventListener("click", () => { close(); anchor?.focus(); });
      header.append(el("h2", "", "账号额度"), refreshButton, closeButton);
      panel.replaceChildren(header);
      if (error) panel.append(el("div", "notice", error));
      if (!snapshot.accounts.length) panel.append(el("div", "empty", loading ? "正在读取账号额度…" : "供应商池中还没有可读取的 ChatGPT 登录账号。"));
      const cards = el("div", "accounts");
      panel.append(cards);
      for (const account of snapshot.accounts) {
        const article = el("article"); article.dataset.account = account.id;
        const info = el("div"), credits = el("div"), five = el("div"), week = el("div"), card = el("div");
        article.append(info, credits, five, week, card);
        info.append(el("h3", "", account.label));
        info.append(el("div", "meta", `ChatGPT ${account.plan || "订阅"}${account.enabled ? "" : " · 供应商已停用"}`));
        appendPeriod(info, account);
        if (account.mismatch) info.append(el("div", "meta", "登录邮箱与供应商名称不同，订阅按登录账号显示"));
        const coupon = account.credits;
        const status = coupon ? `可用 ${coupon.count} 张` : loading ? "查询中…" : "暂时未知";
        const line = el("div", "summary reset-credits");
        line.append(el("span", "", "重置券"), el("span", coupon?.count ? "value" : "meta", status));
        if (coupon?.count && coupon.ticket) {
          const use = el("button", "", "使用重置券");
          use.type = "button";
          use.disabled = loading || submitting || sending.size > 0 || account.stale || !!(coupon.expiresAt && coupon.expiresAt <= now);
          use.onclick = () => confirmCredit(account);
          line.append(use);
        }
        credits.append(line);
        if (feedback?.id === account.id) credits.append(el("div", "notice", feedback.message));
        if (coupon?.expiresAt) credits.append(el("div", "meta", `最近到期：${localResetTime(new Date(coupon.expiresAt))}（本机时间）`));
        for (const window of account.windows) {
          const row = el("div", "window");
          const summary = el("div", "summary");
          summary.append(el("span", "", label(window.minutes)), el("span", "value", `剩余 ${pct(window.remaining)}`));
          if (window.minutes === 300 && account.startBinding && !starts.has(account.id)) {
            const start = el("button", "", "启动 5H");
            start.type = "button";
            start.style.cssText = "padding:1px 7px;font-size:12px;margin-right:auto";
            start.title = "用此账号向 GPT-6 Luna 发送一次简短请求，消耗少量额度，不创建聊天";
            start.disabled = loading || submitting;
            start.onclick = event => { if (event.isTrusted) void startFive(account); };
            summary.insertBefore(start, summary.lastChild);
          }
          const track = el("div", "track");
          track.setAttribute("role", "meter"); track.setAttribute("aria-label", `${label(window.minutes)}剩余额度`);
          track.setAttribute("aria-valuemin", "0"); track.setAttribute("aria-valuemax", "100"); track.setAttribute("aria-valuenow", String(window.remaining));
          const fill = el("div", "fill"); fill.style.width = `${window.remaining}%`;
          fill.dataset.level = window.remaining <= 10 ? "critical" : window.remaining <= 25 ? "low" : "ok";
          track.append(fill);
          const details = el("div", "meta", `已用 ${pct(window.used)} · `);
          const reset = new Date(window.resetsAt);
          const resetsAt = reset.getTime();
          const countdown = el("span", "reset-countdown", resetCountdown(resetsAt, now));
          details.append(countdown);
          if (resetsAt > 0) {
            countdown.dataset.resetAt = String(resetsAt);
            const time = el("time", "", localResetTime(reset));
            time.dateTime = reset.toISOString();
            details.append("（", time, "）");
          }
          row.append(summary, track, details);
          if (window.minutes === 300 && starts.has(account.id))
            row.append(el("div", "meta", starts.get(account.id).message));
          (window.minutes === 300 ? five : window.minutes === 10080 ? week : card).append(row);
        }
        if (!account.windows.length) card.append(el("div", "notice", "暂未取得额度，未知值不会显示为 0%。"));
        if (account.error) card.append(el("div", "notice", account.error));
        if (account.resetPending) card.append(el("div", "notice", "已到重置时间，正在等待官方新读数。"));
        if (account.stale && account.updatedAt && !account.error && !account.resetPending) card.append(el("div", "notice", "当前显示上次读数，最新数据待确认。"));
        if (account.updatedAt) card.append(el("div", "meta", `更新于 ${fullTime(account.updatedAt)}`));
        if (!account.windows.some(w => w.minutes === 300) && account.windows.some(w => w.minutes === 10080)) card.append(el("div", "meta", "官方接口仅返回每周窗口。"));
        cards.append(article);
      }
      panel.append(el("footer", "", `额度每 ${Math.max(60, Number(ctx.config.refreshSeconds) || 60)} 秒刷新，重置与更新用本机时间 · 订阅状态每 15 分钟核验，可手动刷新（北京时间）`));
      if (focusedAction) panel.querySelector(`[data-action="${focusedAction}"]`)?.focus();
    }
    {
      const root = el("div", `${ID}-chips`);
      root.id = `${ID}-titlebar`;
      root.dataset.codexPlusExt = ctx.id;
      root.setAttribute("aria-label", "账号剩余额度");
      root.hidden = true;
      document.body.append(root);
      let layoutSignature = "";
      function layout(force = false) {
        if (ctx.disposed) return;
        if (!root.isConnected) document.body.append(root);
        // The SDK's titlebar slot belongs to the conversation toolbar. Use the
        // real Windows caption area, leaving the native layout completely alone.
        const menu = document.getElementById("application-menu-trigger-file-menu")?.closest('[role="menubar"]');
        const menuRect = menu?.getBoundingClientRect();
        const bar = menu?.parentElement;
        const barRect = bar?.getBoundingClientRect();
        const overlay = navigator.windowControlsOverlay;
        const area = overlay?.visible ? overlay.getTitlebarAreaRect() : null;
        const height = area?.height || barRect?.height || 0;
        if (!menuRect || !barRect || barRect.top > 40 || height < 26) {
          root.hidden = true;
          return;
        }
        const rightEdge = area ? area.x + area.width : barRect.right - (parseFloat(getComputedStyle(bar).paddingRight) || 140);
        const end = Math.min(innerWidth, rightEdge) - 12;
        const available = Math.max(0, end - menuRect.right - (document.getElementById("codexpp-beijing-usage-button") ? 126 : 48));
        const signature = [end, available, barRect.top, height].join(":");
        if (!force && signature === layoutSignature && !root.hidden) return;
        layoutSignature = signature;
        root.hidden = available < 92;
        if (root.hidden) return;
        root.style.right = `${Math.max(0, innerWidth - end)}px`;
        root.style.top = `${Math.max(0, barRect.top + (height - 26) / 2)}px`;
        root.style.maxWidth = `${available}px`;
        root.dataset.mode = "full";
        if (root.scrollWidth > available) root.dataset.mode = "compact";
        if (root.scrollWidth > available) root.dataset.mode = "collapsed";
        if (open) position();
      }
      function update() {
        const accounts = snapshot.accounts.filter(account => account.enabled !== false);
        root.replaceChildren();
        if (!accounts.length) {
          const button = el("button", `${ID}-chip`, loading ? "额度加载中…" : error ? "额度读取失败" : "账号额度");
          button.type = "button"; button.setAttribute("aria-expanded", String(open));
          button.addEventListener("click", () => toggle(button)); root.append(button);
        }
        for (const account of accounts) {
          const button = el("button", `${ID}-chip`);
          button.type = "button";
          button.dataset.account = account.id;
          button.setAttribute("aria-haspopup", "dialog");
          button.setAttribute("aria-expanded", String(open));
          const dot = el("span", `${ID}-dot`); dot.dataset.level = level(account);
          const shortName = account.label.split("@")[0];
          const summary = account.windows.map(w => `${shortLabel(w.minutes)} 剩${pct(w.remaining)}`).join(" · ") || "未知";
          button.append(dot, el("span", "account-label", shortName), el("span", "", `${summary}${account.stale ? " · 待更新" : ""}`));
          button.title = `${account.label}\n${account.windows.map(w => `${label(w.minutes)}剩余 ${pct(w.remaining)}，重置 ${fullTime(w.resetsAt)}`).join("\n")}\n${account.error || (account.updatedAt ? `更新于 ${fullTime(account.updatedAt)}` : "等待数据")}\n点击查看所有账号`;
          button.addEventListener("click", () => toggle(button));
          root.append(button);
          if (anchor?.dataset.account === account.id) anchor = button;
        }
        if (accounts.length) {
          const summary = el("button", `${ID}-chip compact-summary`, `账号额度 · ${accounts.length}`);
          summary.type = "button";
          summary.setAttribute("aria-haspopup", "dialog");
          summary.setAttribute("aria-expanded", String(open));
          summary.addEventListener("click", () => toggle(summary));
          root.append(summary);
          if (anchor?.classList.contains("compact-summary")) anchor = summary;
        }
        layout(true);
      }
      subscribers.add(update); update();
      ctx.effect(() => () => { subscribers.delete(update); root.remove(); });
      ctx.onScan(() => layout());
      ctx.listen(window, "resize", () => layout(true));
      if (navigator.windowControlsOverlay) ctx.listen(navigator.windowControlsOverlay, "geometrychange", () => layout(true));
    }
    async function refresh(force) {
      if (loading || ctx.disposed || dialog || submitting) return;
      if (sending.size) { refreshDue = true; return; }
      loading = true;
      // Keep both readings ready for the next open, even while the panel is closed.
      const includeCredits = true;
      for (const update of subscribers) update();
      renderPanel();
      try {
        let next;
        try { next = await ctx.backend.call("snapshot", { force, includeCredits, includeSubscription: true }); }
        catch (failure) {
          // A completed short-lived worker may still have an old host registry
          // entry. One read-only retry lets Codex++ replace that dead worker.
          if (!/后台.*(退出|回应)|pipe|EPIPE/i.test(String(failure?.message || ""))) throw failure;
          next = await ctx.backend.call("snapshot", { force, includeCredits, includeSubscription: true });
        }
        if (ctx.disposed) return;
        if (!Array.isArray(next?.accounts)) throw new Error("后台未返回账号额度");
        snapshot = next; error = "";
      } catch (failure) {
        if (ctx.disposed) return;
        error = String(failure?.message || "读取额度失败").slice(0, 240);
        snapshot = { ...snapshot, accounts: snapshot.accounts.map(account => ({ ...account, credits: null, period: null, stale: true })) };
      } finally {
        loading = false;
        if (!ctx.disposed) { for (const update of subscribers) update(); renderPanel(); }
      }
    }
    ctx.listen(document, "pointerdown", event => {
      if (open && !panel.contains(event.target) && !event.target?.closest?.(`.${ID}-chips`)) close();
    });
    const previousHints = document.getElementById("codex-plus-command-hints");
    if (previousHints) {
      for (const row of [...previousHints.children]) {
        if (row.querySelector("strong")?.textContent === "/quota") row.remove();
      }
      if (!previousHints.childElementCount) previousHints.remove();
    }
    const composer = target => target?.closest?.('[data-codex-composer][contenteditable="true"]');
    ctx.listen(document, "input", event => {
      if (open && composer(event.target)) close();
    });
    ctx.listen(window, "keydown", event => {
      if (event.isComposing || event.key !== "Escape" || !open) return;
      if (dialog) { event.preventDefault(); event.stopImmediatePropagation(); dialog.close(); return; }
      const restoreFocus = panel.contains(document.activeElement);
      close();
      if (restoreFocus) anchor?.focus();
    }, true);
    ctx.listen(document, "keydown", event => {
      if (event.isComposing || event.defaultPrevented) return;
      const editor = composer(event.target);
      if (event.key !== "Enter" || !editor || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      // The SDK's command registration creates a second popup over Codex's own menu.
      if (editor.innerText.trim() !== "/quota") {
        close();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const selection = editor.ownerDocument.getSelection();
      if (selection) {
        const range = editor.ownerDocument.createRange();
        range.selectNodeContents(editor);
        selection.removeAllRanges();
        selection.addRange(range);
        editor.ownerDocument.execCommand("delete");
      }
      show();
    }, true);
    ctx.listen(window, "resize", () => { if (open) position(); });
    ctx.listen(document, "visibilitychange", updateCountdowns);
    ctx.setInterval(updateCountdowns, 1000);
    ctx.setInterval(() => { if (!document.hidden) void refresh(false); }, Math.max(60, Number(ctx.config.refreshSeconds) || 60) * 1000);
    ctx.registerMenuItem({ label: "账号额度", description: "查看供应商池中各账号的剩余额度与重置时间", buttonLabel: "查看", onActivate: () => show() });
    void refresh(false);
  });
})();
