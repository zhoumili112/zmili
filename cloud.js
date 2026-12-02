"use strict";

function createLedgerCloud({ bindOwner, mergeLocal }) {
  const $ = id => document.getElementById(id);
  const phonePattern = /^[0-9]{11}$/;
  const loginAlias = /^([0-9]{11})@zmili\.app$/;
  const localOnly = "未登录（仅存本地）";
  const failed = "同步失败，已暂存本地";
  const { readSyncedState, sameLedgerValue } = ledgerData;
  const { projectUrl, publicKey } = ledgerCloudConfig;
  const payloadOf = ({ cloudOwner, ...payload }) => payload;

  function isPublicKey(key) {
    if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
    try {
      const parts = key.split(".");
      return parts.length === 3 && JSON.parse(atob(parts[1].replaceAll("-", "+").replaceAll("_", "/"))).role === "anon";
    } catch {
      return false;
    }
  }

  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(projectUrl) && isPublicKey(publicKey);
  let client;
  let connecting;
  let user = null;
  let epoch = 0;
  let blocked = false;
  let timer;
  let inProgress;
  let queued = false;
  let authBusy = false;
  let signingOut = false;
  let mode = "login";
  let status = "";
  let lastSync = 0;
  const statusKey = id => "riyong-ledger.cloud.last-sync." + projectUrl.replace(/\/$/, "") + "." + id;

  function renderAccount() {
    const phone = user?.phone;
    const account = phone ? phone.slice(0, 3) + "****" + phone.slice(-4) : localOnly;
    const detail = status || (user ? "等待同步" : "");
    const time = user && lastSync ? new Date(lastSync) : null;
    const menuDetail = status === "已同步" && time ? detail + " " + time.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : detail;
    $("cloud-menu-status").textContent = [account, menuDetail].filter(Boolean).join(" · ");
    $("cloud-account").textContent = account;
    $("cloud-sync-status").textContent = detail;
    $("cloud-last-sync").textContent = time ? "最近同步 " + time.toLocaleString("zh-CN") : "";
    $("cloud-auth-form").hidden = Boolean(user);
    $("cloud-signed-in").hidden = !user;
    $("cloud-config-note").hidden = configured;
    $("cloud-submit").disabled = !configured || authBusy;
    $("cloud-sign-out").disabled = authBusy;
    $("cloud-sync-now").disabled = Boolean(inProgress) || Boolean(authBusy) || blocked;
  }

  function acceptSession(session) {
    const phone = loginAlias.exec(session?.user?.email ?? "")?.[1];
    const next = phone && session.user.id ? { id: session.user.id, phone } : null;
    if (next?.id === user?.id) return;
    user = next;
    epoch += 1;
    blocked = false;
    queued = false;
    status = "";
    clearTimeout(timer);
    try { lastSync = user ? Number(localStorage.getItem(statusKey(user.id))) || 0 : 0; }
    catch { lastSync = 0; }
    $("cloud-message").textContent = "";
    renderAccount();
    if (user) schedule(0);
  }

  function loadSdk() {
    if (window.supabase?.createClient) return Promise.resolve(window.supabase);
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const fail = () => { clearTimeout(timeout); script.remove(); reject(new Error("连接服务暂不可用。")); };
      const timeout = setTimeout(fail, 10000);
      script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js";
      script.integrity = "sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV";
      script.crossOrigin = "anonymous";
      script.onload = () => {
        if (!window.supabase?.createClient) return fail();
        clearTimeout(timeout);
        resolve(window.supabase);
      };
      script.onerror = fail;
      document.head.append(script);
    });
  }

  function connect() {
    if (!configured) return Promise.reject(new Error("云同步尚未配置。"));
    if (!connecting) {
      connecting = (async () => {
        const sdk = await loadSdk();
        const instance = sdk.createClient(projectUrl, publicKey, {
          auth: { detectSessionInUrl: false, storageKey: "zmili.auth." + new URL(projectUrl).hostname },
        });
        client = instance;
        const { data: { subscription } } = instance.auth.onAuthStateChange((_event, session) => acceptSession(session));
        try {
          const result = await instance.auth.getSession();
          if (result.error) throw result.error;
          acceptSession(result.data.session);
          return instance;
        } catch (error) {
          subscription.unsubscribe();
          client = undefined;
          throw error;
        }
      })().catch(error => { connecting = undefined; throw error; });
    }
    return connecting;
  }

  const withTimeout = query => typeof AbortSignal.timeout === "function" ? query.abortSignal(AbortSignal.timeout(12000)) : query;

  async function exchange(account, current) {
    if (!await bindOwner(account.id, current)) {
      if (current()) {
        blocked = true;
        status = "此浏览器的账本已绑定另一手机号，同步已暂停";
      }
      return false;
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!current()) return false;
      const result = await withTimeout(client.from("user_ledgers").select("payload,updated_at").eq("user_id", account.id)).maybeSingle();
      if (result.error) throw result.error;
      const row = result.data;
      const rowTime = row?.updated_at ? Date.parse(row.updated_at) : 0;
      if (!Number.isFinite(rowTime)) throw new Error("云端同步时间无效。");
      const remote = row ? readSyncedState(row.payload, rowTime) : null;
      const local = await mergeLocal(account.id, remote, current);
      if (!local || !current()) return false;
      const payload = payloadOf(local);
      if (remote && sameLedgerValue(payload, payloadOf(remote))) return true;

      const updatedAt = new Date(Math.max(Date.now(), rowTime + 1)).toISOString();
      const table = client.from("user_ledgers");
      let write;
      if (row) {
        const update = table.update({ payload, updated_at: updatedAt }).eq("user_id", account.id);
        write = row.updated_at === null ? update.is("updated_at", null) : update.eq("updated_at", row.updated_at);
      } else {
        write = table.upsert({ user_id: account.id, payload, updated_at: updatedAt }, { onConflict: "user_id", ignoreDuplicates: true });
      }
      const saved = await withTimeout(write.select("updated_at")).maybeSingle();
      if (saved.error) throw saved.error;
      if (saved.data) return true;
    }
    throw new Error("云端账本刚刚更新，请稍后再试。");
  }

  function syncNow() {
    clearTimeout(timer);
    if (!user || !client || blocked || signingOut) return;
    if (inProgress) { queued = true; return inProgress; }
    if (navigator.onLine === false) { status = failed; renderAccount(); return; }
    const account = user;
    const revision = epoch;
    const current = () => user?.id === account.id && epoch === revision && !signingOut;
    status = "正在同步";
    inProgress = exchange(account, current).then(success => {
      if (!success || !current()) return;
      lastSync = Date.now();
      status = "已同步";
      try { localStorage.setItem(statusKey(account.id), String(lastSync)); } catch {}
    }).catch(() => { if (current()) status = failed; }).finally(() => {
      inProgress = undefined;
      renderAccount();
      if (queued) { queued = false; schedule(0); }
    });
    renderAccount();
    return inProgress;
  }

  function schedule(delay = 650) {
    if (!user || blocked || signingOut) return;
    clearTimeout(timer);
    timer = setTimeout(syncNow, delay);
  }

  function reconnect() {
    if (!configured) return;
    if (client) { schedule(0); return; }
    connect().then(() => {
      if (!user) status = "";
      renderAccount();
    }).catch(() => { status = failed; renderAccount(); });
  }

  function authMessage(error, register) {
    switch (error?.code) {
      case "invalid_credentials": return "手机号或密码不正确。";
      case "user_already_exists":
      case "email_exists": return "该手机号已注册，请直接登录。";
      case "email_not_confirmed": return "该手机号的账号尚未启用，请联系管理员。";
      case "weak_password": return "密码强度不足，请换一个密码。";
      case "signup_disabled": return "目前未开放手机号注册。";
      case "over_email_send_rate_limit":
      case "over_request_rate_limit": return "操作过于频繁，请稍后再试。";
      default: return register ? "注册失败，请检查网络后重试。" : "登录失败，请检查网络后重试。";
    }
  }

  function setMode(next) {
    mode = next;
    const register = mode === "register";
    $("cloud-login-mode").setAttribute("aria-pressed", String(!register));
    $("cloud-register-mode").setAttribute("aria-pressed", String(register));
    $("cloud-password").autocomplete = register ? "new-password" : "current-password";
    $("cloud-submit").textContent = register ? "注册" : "登录";
    $("cloud-message").textContent = "";
  }

  $("cloud-login-mode").addEventListener("click", () => setMode("login"));
  $("cloud-register-mode").addEventListener("click", () => setMode("register"));
  $("cloud-auth-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!configured || authBusy) return;
    const phone = $("cloud-phone").value.trim();
    const password = $("cloud-password").value;
    const register = mode === "register";
    const message = $("cloud-message");
    if (!phonePattern.test(phone)) { message.textContent = "请输入有效的 11 位手机号。"; return; }
    if (!password || (register && password.length < 6)) {
      message.textContent = register ? "请输入至少 6 位密码。" : "请输入密码。";
      return;
    }
    authBusy = true;
    message.textContent = "";
    renderAccount();
    try {
      const sdk = await connect();
      const credentials = { email: phone + "@zmili.app", password };
      const result = register ? await sdk.auth.signUp(credentials) : await sdk.auth.signInWithPassword(credentials);
      if (result.error) throw result.error;
      $("cloud-password").value = "";
      acceptSession(result.data.session);
      if (!user) message.textContent = "未能建立登录会话。请让管理员检查手机号注册设置。";
    } catch (error) {
      message.textContent = authMessage(error, register);
    } finally {
      authBusy = false;
      renderAccount();
    }
  });
  $("cloud-sync-now").addEventListener("click", syncNow);
  $("cloud-sign-out").addEventListener("click", async () => {
    if (!user || authBusy) return;
    authBusy = signingOut = true;
    clearTimeout(timer);
    renderAccount();
    try {
      const result = await client.auth.signOut({ scope: "local" });
      if (result.error) throw result.error;
      acceptSession(null);
      $("cloud-auth-form").reset();
    } catch {
      $("cloud-message").textContent = "退出登录失败，请联网后重试。";
    } finally {
      authBusy = signingOut = false;
      renderAccount();
      if (user) schedule(0);
    }
  });
  window.addEventListener("online", reconnect);
  window.addEventListener("offline", () => { if (user && !blocked) { status = failed; renderAccount(); } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) reconnect(); });
  renderAccount();
  return { schedule, start: reconnect };
}
