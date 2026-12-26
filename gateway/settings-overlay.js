/*
 * settings-overlay.js - 原生 WPS AI 面板「本地模型设置」浮层 UI（stage35）
 *
 * 托管路由：GET http://127.0.0.1:8788/api/ui/settings-overlay.js
 * 注入方式：由 hook/stage31_network.js 按严格页面白名单在主世界幂等加载。
 * 设计原则：
 *   - 零外部依赖，纯原生 HTML/CSS/JS + Shadow DOM 样式隔离；
 *   - 只管理本地 OpenAI 兼容模型 API + MCP 接入 JSON 复制 + Hook 运行状态摘要；
 *   - 绝不接触灵犀 wps_sid 或旧 addins 侧边栏；
 *   - 全部逻辑 try/catch 保护，网关未启动或异常时绝不影响 WPS 正常使用。
 */
(function mountDshLocalAiSettings() {
  "use strict";
  try {
    if (window.self !== window.top) {
      try { document.documentElement.setAttribute("data-dsh-settings-ui", "subframe-skip"); } catch (e) {}
      return;
    }
    var ROOT_ID = "dsh-local-ai-settings-root";
    if (document.getElementById(ROOT_ID)) {
      try { document.documentElement.setAttribute("data-dsh-settings-ui", "mounted"); } catch (e) {}
      return;
    }

    var GATEWAY = "http://127.0.0.1:8788";
    try {
      if (typeof window.__DSH_GATEWAY_URL__ === "string" && /^https?:\/\//i.test(window.__DSH_GATEWAY_URL__)) {
        GATEWAY = window.__DSH_GATEWAY_URL__.replace(/\/+$/, "");
      }
    } catch (e) {}

    var DOCK_STYLE_ID = "dsh-local-ai-dock-style";
    if (!document.getElementById(DOCK_STYLE_ID)) {
      var dockStyle = document.createElement("style");
      dockStyle.id = DOCK_STYLE_ID;
      dockStyle.textContent = [
        "html[data-dsh-dock='bottom'] { height: calc(100vh - 32px) !important; max-height: calc(100vh - 32px) !important; box-sizing: border-box !important; }",
        "html[data-dsh-dock='bottom'] > body { height: 100% !important; max-height: 100% !important; min-height: 0 !important; box-sizing: border-box !important; }",
        "html[data-dsh-dock='bottom'] > body > #app, html[data-dsh-dock='bottom'] > body > #root { height: 100% !important; max-height: calc(100vh - 32px) !important; min-height: 0 !important; box-sizing: border-box !important; }"
      ].join("\n");
      (document.head || document.documentElement).appendChild(dockStyle);
    }

    var host = document.createElement("div");
    host.id = ROOT_ID;
    host.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;z-index:2147483640;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;";
    var mountParent = document.body || document.documentElement;
    if (!mountParent) return;
    mountParent.appendChild(host);

    var shadow = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;

    var style = document.createElement("style");
    style.textContent = [
      ":host, * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif; }",
      ".dsh-bottom-bar { position: fixed; left: 0; right: 0; bottom: 0; height: 32px; z-index: 2147483641; pointer-events: auto; display: flex; align-items: center; justify-content: flex-end; gap: 6px; padding: 0 10px; background: rgba(248,250,252,0.96); border-top: 1px solid #e2e8f0; backdrop-filter: blur(6px); user-select: none; }",
      ".dsh-bottom-bar.hidden-compact, .dsh-bottom-bar.hidden-dup { display: none !important; }",
      ".dsh-bottom-bar.collapsed { left: auto; background: transparent; border-top: none; backdrop-filter: none; padding: 0 8px 4px 0; height: 28px; }",
      ".dsh-status-pill { margin-right: auto; display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: #64748b; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
      ".dsh-status-dot { width: 6px; height: 6px; border-radius: 3px; background: #94a3b8; flex-shrink: 0; }",
      ".dsh-status-dot.ok { background: #10b981; }",
      ".dsh-status-dot.warn { background: #f59e0b; }",
      ".dsh-status-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
      ".dsh-bottom-bar.collapsed .dsh-status-pill { display: none; }",
      ".dsh-fab { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 9px; border-radius: 11px; border: 1px solid rgba(37,99,235,0.28); background: #ffffff; color: #1e3a8a; font-size: 11px; font-weight: 600; cursor: pointer; transition: all .15s ease; user-select: none; white-space: nowrap; flex-shrink: 0; }",
      ".dsh-fab:hover { background: #eff6ff; border-color: #2563eb; color: #1d4ed8; }",
      ".dsh-fab.collapsed { padding: 0 7px; }",
      ".dsh-fab-btn { background: #2563eb; border-color: #2563eb; color: #ffffff; }",
      ".dsh-fab-btn:hover { background: #1d4ed8; border-color: #1d4ed8; color: #ffffff; }",
      ".dsh-fab-btn.warn { background: #d97706; border-color: #d97706; color: #ffffff; }",
      ".dsh-fab-btn.warn:hover { background: #b45309; border-color: #b45309; color: #ffffff; }",
      ".dsh-fab-copy { border-color: rgba(16,185,129,0.35); color: #065f46; }",
      ".dsh-fab-copy:hover { background: #ecfdf5; border-color: #10b981; color: #047857; }",
      ".dsh-fab-min { width: 20px; height: 20px; border-radius: 10px; border: 1px solid rgba(148,163,184,0.45); background: rgba(255,255,255,0.92); color: #64748b; font-size: 11px; line-height: 18px; text-align: center; cursor: pointer; padding: 0; flex-shrink: 0; }",
      ".dsh-fab-min:hover { background: #f1f5f9; color: #0f172a; }",
      ".dsh-backdrop { position: fixed; inset: 0; background: rgba(15,23,42,0.28); z-index: 2147483642; pointer-events: auto; display: none; align-items: flex-start; justify-content: flex-end; padding: 20px 12px 42px 12px; }",
      ".dsh-backdrop.open { display: flex; }",
      ".dsh-panel { width: min(390px, calc(100vw - 24px)); max-height: calc(100vh - 56px); overflow-y: auto; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; box-shadow: 0 12px 32px rgba(15,23,42,0.2); color: #0f172a; font-size: 12px; }",
      ".dsh-hd { position: sticky; top: 0; background: #ffffff; z-index: 2; display: flex; align-items: center; justify-content: space-between; padding: 11px 14px; border-bottom: 1px solid #f1f5f9; }",
      ".dsh-title { font-size: 13px; font-weight: 600; color: #0f172a; display: flex; align-items: center; gap: 6px; }",
      ".dsh-close { width: 24px; height: 24px; border-radius: 6px; border: none; background: transparent; color: #64748b; font-size: 16px; cursor: pointer; line-height: 24px; }",
      ".dsh-close:hover { background: #f1f5f9; color: #0f172a; }",
      ".dsh-body { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 12px; }",
      ".dsh-card { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 11px; background: #f8fafc; }",
      ".dsh-card-hd { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; font-weight: 600; color: #1e293b; font-size: 12px; }",
      ".dsh-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }",
      ".dsh-field:last-child { margin-bottom: 0; }",
      ".dsh-label { display: flex; align-items: center; justify-content: space-between; color: #475569; font-size: 11px; }",
      ".dsh-input, .dsh-select { width: 100%; height: 30px; padding: 0 8px; border: 1px solid #cbd5e1; border-radius: 6px; background: #ffffff; color: #0f172a; font-size: 12px; outline: none; }",
      ".dsh-input:focus, .dsh-select:focus { border-color: #2563eb; box-shadow: 0 0 0 2px rgba(37,99,235,0.12); }",
      ".dsh-row { display: flex; gap: 6px; align-items: center; }",
      ".dsh-row > .dsh-input { flex: 1; }",
      ".dsh-btn { height: 30px; padding: 0 11px; border-radius: 6px; border: 1px solid #cbd5e1; background: #ffffff; color: #1e293b; font-size: 12px; cursor: pointer; white-space: nowrap; }",
      ".dsh-btn:hover { background: #f1f5f9; }",
      ".dsh-btn:disabled { opacity: 0.55; cursor: not-allowed; }",
      ".dsh-btn-primary { background: #2563eb; border-color: #2563eb; color: #ffffff; font-weight: 500; }",
      ".dsh-btn-primary:hover { background: #1d4ed8; }",
      ".dsh-btn-block { width: 100%; }",
      ".dsh-btn-sm { height: 24px; padding: 0 8px; font-size: 11px; }",
      ".dsh-actions { display: flex; gap: 8px; margin-top: 8px; }",
      ".dsh-actions > .dsh-btn { flex: 1; }",
      ".dsh-msg { margin-top: 7px; padding: 6px 8px; border-radius: 6px; font-size: 11px; line-height: 1.45; display: none; word-break: break-all; }",
      ".dsh-msg.show { display: block; }",
      ".dsh-msg.ok { background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; }",
      ".dsh-msg.err { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }",
      ".dsh-msg.info { background: #eff6ff; border: 1px solid #bfdbfe; color: #1e40af; }",
      ".dsh-badge { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 500; }",
      ".dsh-badge-ok { background: #dcfce7; color: #166534; }",
      ".dsh-badge-warn { background: #fef3c7; color: #92400e; }",
      ".dsh-badge-muted { background: #e2e8f0; color: #475569; }",
      ".dsh-pre { margin: 0; padding: 8px; border-radius: 6px; background: #0f172a; color: #e2e8f0; font-family: Consolas, 'Courier New', monospace; font-size: 11px; line-height: 1.4; max-height: 130px; overflow: auto; white-space: pre-wrap; word-break: break-all; }",
      ".dsh-kv { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; font-size: 11px; }",
      ".dsh-kv-item { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 8px; }",
      ".dsh-kv-k { color: #64748b; font-size: 10px; margin-bottom: 2px; }",
      ".dsh-kv-v { color: #0f172a; font-weight: 600; }",
      ".dsh-warns { margin-top: 8px; padding: 6px 8px; border-radius: 6px; font-size: 11px; line-height: 1.45; }",
      ".dsh-warns.ok { background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; }",
      ".dsh-warns.warn { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; }",
      ".dsh-warns ul { margin: 4px 0 0 16px; padding: 0; }"
    ].join("\n");
    shadow.appendChild(style);

    var container = document.createElement("div");
    container.innerHTML = [
      '<div class="dsh-bottom-bar" id="dsh-bottom-bar">',
      '  <span class="dsh-status-pill" id="dsh-status-pill" title="当前本地模型状态"><span class="dsh-status-dot" id="dsh-status-dot"></span><span class="dsh-status-text" id="dsh-status-text">本地模型</span></span>',
      '  <button type="button" class="dsh-fab dsh-fab-copy" id="dsh-fab-copy" title="一键复制最近一次本地模型生成结果">📋 <span id="dsh-fab-copy-label">复制</span></button>',
      '  <button type="button" class="dsh-fab dsh-fab-btn" id="dsh-fab-btn" title="打开本地模型 API 设置">⚙ <span id="dsh-fab-label">API 设置</span></button>',
      '  <button type="button" class="dsh-fab-min" id="dsh-fab-min" title="收起/展开底栏">‹</button>',
      '</div>',
      '<div class="dsh-backdrop" id="dsh-backdrop">',
      '  <div class="dsh-panel" role="dialog" aria-label="本地模型设置">',
      '    <div class="dsh-hd">',
      '      <div class="dsh-title">⚙ 本地模型设置 <span class="dsh-badge dsh-badge-muted" id="dsh-gw-pill">检测中</span></div>',
      '      <button type="button" class="dsh-close" id="dsh-close-btn" title="关闭">×</button>',
      '    </div>',
      '    <div class="dsh-body">',
      '      <div class="dsh-card">',
      '        <div class="dsh-card-hd"><span>本次生成结果</span><span class="dsh-badge dsh-badge-muted" id="dsh-reply-meta">一键复制</span></div>',
      '        <button type="button" class="dsh-btn dsh-btn-primary dsh-btn-block" id="dsh-copy-reply-btn">复制本次结果</button>',
      '        <div class="dsh-msg" id="dsh-reply-msg"></div>',
      '      </div>',
      '      <div class="dsh-card">',
      '        <div class="dsh-card-hd"><span>本地 OpenAI 兼容模型</span><span class="dsh-badge dsh-badge-muted" id="dsh-key-badge">未配置 Key</span></div>',
      '        <div class="dsh-field">',
      '          <label class="dsh-label" for="dsh-base-url"><span>API Base URL</span></label>',
      '          <input class="dsh-input" id="dsh-base-url" type="url" placeholder="http://127.0.0.1:11434/v1" autocomplete="off" />',
      '        </div>',
      '        <div class="dsh-field">',
      '          <label class="dsh-label" for="dsh-api-key"><span>API Key</span><span id="dsh-key-hint">留空保持已保存的 Key</span></label>',
      '          <input class="dsh-input" id="dsh-api-key" type="password" placeholder="留空则保持原 Key 不变" autocomplete="new-password" />',
      '        </div>',
      '        <div class="dsh-field">',
      '          <label class="dsh-label" for="dsh-model-name"><span>模型名称</span></label>',
      '          <div class="dsh-row">',
      '            <input class="dsh-input" id="dsh-model-name" type="text" placeholder="例如 qwen2.5:14b / gpt-4o-mini" autocomplete="off" />',
      '            <button type="button" class="dsh-btn" id="dsh-fetch-models">拉取模型</button>',
      '          </div>',
      '          <select class="dsh-select" id="dsh-model-select" style="display:none;margin-top:4px;"></select>',
      '        </div>',
      '        <div class="dsh-field">',
      '          <label class="dsh-label" for="dsh-temp"><span>Temperature (0 ~ 2)</span></label>',
      '          <input class="dsh-input" id="dsh-temp" type="number" min="0" max="2" step="0.1" value="0.2" />',
      '        </div>',
      '        <div class="dsh-actions">',
      '          <button type="button" class="dsh-btn" id="dsh-test-btn">测试连接</button>',
      '          <button type="button" class="dsh-btn dsh-btn-primary" id="dsh-save-btn">保存并立即生效</button>',
      '        </div>',
      '        <div class="dsh-msg" id="dsh-form-msg"></div>',
      '      </div>',
      '      <div class="dsh-card">',
      '        <div class="dsh-card-hd"><span>MCP 接入配置 (mcpServers)</span><button type="button" class="dsh-btn dsh-btn-sm" id="dsh-copy-mcp">一键复制</button></div>',
      '        <pre class="dsh-pre" id="dsh-mcp-json">加载中...</pre>',
      '        <div class="dsh-msg" id="dsh-mcp-msg"></div>',
      '      </div>',
      '      <div class="dsh-card">',
      '        <div class="dsh-card-hd"><span>运行状态摘要</span><button type="button" class="dsh-btn dsh-btn-sm" id="dsh-refresh-status">刷新</button></div>',
      '        <div class="dsh-kv">',
      '          <div class="dsh-kv-item"><div class="dsh-kv-k">网关状态</div><div class="dsh-kv-v" id="dsh-st-gw">-</div></div>',
      '          <div class="dsh-kv-item"><div class="dsh-kv-k">Hook 模式</div><div class="dsh-kv-v" id="dsh-st-mode">-</div></div>',
      '          <div class="dsh-kv-item"><div class="dsh-kv-k">已挂接 WPS</div><div class="dsh-kv-v" id="dsh-st-wps">-</div></div>',
      '          <div class="dsh-kv-item"><div class="dsh-kv-k">P0 命中 / 污染</div><div class="dsh-kv-v" id="dsh-st-p0">-</div></div>',
      '        </div>',
      '        <div class="dsh-warns ok" id="dsh-st-warns">等待加载...</div>',
      '      </div>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join("\n");
    shadow.appendChild(container);

    var $ = function (id) { return shadow.getElementById(id); };
    var bottomBar = $("dsh-bottom-bar");
    var statusPill = $("dsh-status-pill");
    var statusDot = $("dsh-status-dot");
    var statusText = $("dsh-status-text");
    var fabCopyBtn = $("dsh-fab-copy");
    var fabCopyLabel = $("dsh-fab-copy-label");
    var fabBtn = $("dsh-fab-btn");
    var fabLabel = $("dsh-fab-label");
    var fabMin = $("dsh-fab-min");
    var backdrop = $("dsh-backdrop");
    var closeBtn = $("dsh-close-btn");
    var gwPill = $("dsh-gw-pill");
    var replyMeta = $("dsh-reply-meta");
    var copyReplyBtn = $("dsh-copy-reply-btn");
    var replyMsg = $("dsh-reply-msg");
    var keyBadge = $("dsh-key-badge");
    var baseUrlInput = $("dsh-base-url");
    var apiKeyInput = $("dsh-api-key");
    var modelNameInput = $("dsh-model-name");
    var modelSelect = $("dsh-model-select");
    var tempInput = $("dsh-temp");
    var fetchModelsBtn = $("dsh-fetch-models");
    var testBtn = $("dsh-test-btn");
    var saveBtn = $("dsh-save-btn");
    var formMsg = $("dsh-form-msg");
    var mcpJsonEl = $("dsh-mcp-json");
    var copyMcpBtn = $("dsh-copy-mcp");
    var mcpMsg = $("dsh-mcp-msg");
    var refreshStatusBtn = $("dsh-refresh-status");
    var stGw = $("dsh-st-gw");
    var stMode = $("dsh-st-mode");
    var stWps = $("dsh-st-wps");
    var stP0 = $("dsh-st-p0");
    var stWarns = $("dsh-st-warns");

    var currentProfile = "api";
    var mcpJsonText = "";
    var collapsed = false;
    var fabCopyTimer = null;
    var resizeTimer = null;
    var isHistorySidebar = /\/addons\/kwebaihistorysession\//i.test(String(location.pathname || ""));
    var barId = "ov-" + (isHistorySidebar ? "history" : "panel") + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    var barPriority = isHistorySidebar ? 30 : 80;
    var barRole = isHistorySidebar ? "history-sidebar" : "ai-panel";
    var isLeader = !isHistorySidebar;

    function syncBarLease(forceAction) {
      try {
        var action = forceAction || ((isCompactPopup() || document.hidden) ? "release" : "claim");
        fetch(GATEWAY + "/api/ui/bar-lease", {
          method: "POST",
          cache: "no-store",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: barId,
            role: barRole,
            priority: barPriority,
            action: action,
            focused: Boolean(document.hasFocus && document.hasFocus())
          }),
          keepalive: action === "release"
        }).then(function (r) {
          return r.json();
        }).then(function (j) {
          if (j && j.ok) {
            isLeader = Boolean(j.isLeader);
            updateDockVisibility();
          }
        }).catch(function () {
          if (action === "claim") {
            isLeader = true;
            updateDockVisibility();
          }
        });
      } catch (e) {}
    }

    function isCompactPopup() {
      try {
        var path = String(location.pathname || "");
        if (/\/(?:popup|dialog|customDialog|widget|exit|login|setting|errorword|okword|paster|pasterContract)\.html$/i.test(path)) return true;
        if (/\/addons\/(?:pool\/[^\/]+\/)?karticlewebcloudsummary(?:_[^\/]+)?\//i.test(path)) return true;
        var w = window.innerWidth || 0;
        var h = window.innerHeight || 0;
        if (w > 0 && h > 0) {
          if (h < 540 || w < 240) return true;
          if (/\/addons\/(?:pool\/[^\/]+\/)?ketaitoolbox(?:_[^\/]+)?\//i.test(path) && h < 660) return true;
        }
      } catch (e) {}
      return false;
    }

    function updateDockVisibility() {
      if (!bottomBar) return;
      var compact = isCompactPopup();
      if (compact) {
        bottomBar.classList.add("hidden-compact");
        bottomBar.classList.remove("hidden-dup");
        document.documentElement.removeAttribute("data-dsh-dock");
        document.documentElement.setAttribute("data-dsh-settings-mode", "hidden-compact");
        return;
      }
      bottomBar.classList.remove("hidden-compact");
      if (!isLeader) {
        bottomBar.classList.add("hidden-dup");
        document.documentElement.removeAttribute("data-dsh-dock");
        document.documentElement.setAttribute("data-dsh-settings-mode", "hidden-dup");
        return;
      }
      bottomBar.classList.remove("hidden-dup");
      if (collapsed) {
        bottomBar.classList.add("collapsed");
        document.documentElement.removeAttribute("data-dsh-dock");
        document.documentElement.setAttribute("data-dsh-settings-mode", "collapsed");
      } else {
        bottomBar.classList.remove("collapsed");
        document.documentElement.setAttribute("data-dsh-dock", "bottom");
        document.documentElement.setAttribute("data-dsh-settings-mode", "dock-bottom");
      }
      if (statusPill) {
        var vw = window.innerWidth || 0;
        statusPill.style.display = (!collapsed && vw >= 330) ? "inline-flex" : "none";
      }
    }

    function refreshStatusBar(p) {
      var ready = Boolean(p && p.baseUrl) && Boolean(p && p.name);
      if (statusDot) statusDot.className = "dsh-status-dot " + (ready ? "ok" : "warn");
      if (statusText) {
        statusText.textContent = ready
          ? (String(p.name || "本地模型") + (p.hasApiKey ? "" : " · 无 Key"))
          : "未配置本地模型";
      }
      if (fabBtn) {
        fabBtn.classList.toggle("warn", !ready);
        fabBtn.title = ready
          ? ("本地模型 API 设置：" + String(p.name || "本地模型"))
          : "尚未配置本地模型 API — 点此设置";
      }
    }

    function showMsg(el, kind, text) {
      el.className = "dsh-msg show " + kind;
      el.textContent = String(text || "");
    }

    function hideMsg(el) {
      el.className = "dsh-msg";
      el.textContent = "";
    }

    function apiFetch(path, opts) {
      return fetch(GATEWAY + path, Object.assign({ cache: "no-store", credentials: "omit" }, opts || {}))
        .then(function (r) {
          return r.text().then(function (text) {
            var json = null;
            try { json = JSON.parse(text); } catch (e) {}
            return { ok: r.ok, status: r.status, json: json, text: text };
          });
        });
    }

    function applyConfigData(data) {
      if (!data || !data.profiles) return;
      currentProfile = data.defaultProfile || "api";
      var p = data.profiles[currentProfile] || Object.values(data.profiles)[0] || {};
      baseUrlInput.value = p.baseUrl || "";
      apiKeyInput.value = "";
      modelNameInput.value = p.name || "";
      tempInput.value = (typeof p.temperature === "number" && isFinite(p.temperature)) ? String(p.temperature) : "0.2";
      if (p.hasApiKey) {
        keyBadge.className = "dsh-badge dsh-badge-ok";
        keyBadge.textContent = "已配置 (" + (p.apiKeyMasked || "****") + ")";
      } else {
        keyBadge.className = "dsh-badge dsh-badge-muted";
        keyBadge.textContent = "未配置 Key";
      }
      refreshStatusBar(p);
      if (data.mcpConfig) {
        mcpJsonText = JSON.stringify(data.mcpConfig, null, 2);
        mcpJsonEl.textContent = mcpJsonText;
      }
    }

    function loadConfig() {
      hideMsg(formMsg);
      return apiFetch("/api/config", { method: "GET" })
        .then(function (res) {
          if (!res.ok || !res.json || !res.json.ok) {
            throw new Error((res.json && res.json.error) || ("HTTP " + res.status));
          }
          gwPill.className = "dsh-badge dsh-badge-ok";
          gwPill.textContent = "网关在线";
          applyConfigData(res.json);
        })
        .catch(function (err) {
          gwPill.className = "dsh-badge dsh-badge-warn";
          gwPill.textContent = "网关离线";
          showMsg(formMsg, "err", "无法连接本地网关 (" + GATEWAY + ")：" + (err && err.message ? err.message : String(err)));
        });
    }

    function loadHookStatus() {
      stGw.textContent = "检测中...";
      return apiFetch("/api/hook-status", { method: "GET" })
        .then(function (res) {
          if (!res.ok || !res.json) throw new Error("HTTP " + res.status);
          var d = res.json;
          stGw.textContent = "在线 (" + (d.gateway || GATEWAY).replace(/^https?:\/\//, "") + ")";
          var mode = d.mode || (d.standby ? "idle-no-wps" : (d.runnerAlive ? "active" : "unknown"));
          stMode.textContent = mode + (d.standby ? " (待机)" : "");
          var attachedCount = Array.isArray(d.attachedWps) ? d.attachedWps.length : 0;
          stWps.textContent = String(attachedCount) + (typeof d.wpsCount === "number" ? " / " + d.wpsCount : "");
          var c = d.counters || {};
          stP0.textContent = String(c.p0 || 0) + " / " + String(c.polluted || 0);
          var warns = Array.isArray(d.warnings) ? d.warnings : [];
          if (warns.length === 0) {
            stWarns.className = "dsh-warns ok";
            stWarns.textContent = "运行正常，0 条告警。";
          } else {
            stWarns.className = "dsh-warns warn";
            stWarns.innerHTML = "";
            var title = document.createElement("div");
            title.textContent = "检测到 " + warns.length + " 条告警：";
            stWarns.appendChild(title);
            var ul = document.createElement("ul");
            for (var i = 0; i < warns.length; i++) {
              var li = document.createElement("li");
              li.textContent = String(warns[i]);
              ul.appendChild(li);
            }
            stWarns.appendChild(ul);
          }
        })
        .catch(function (err) {
          stGw.textContent = "离线";
          stMode.textContent = "-";
          stWps.textContent = "-";
          stP0.textContent = "-";
          stWarns.className = "dsh-warns warn";
          stWarns.textContent = "无法获取运行状态：" + (err && err.message ? err.message : String(err));
        });
    }

    function runProbe(populateDropdown) {
      var payload = {
        profile: currentProfile,
        baseUrl: baseUrlInput.value.trim(),
        apiKey: apiKeyInput.value.trim(),
        name: modelNameInput.value.trim()
      };
      showMsg(formMsg, "info", populateDropdown ? "正在拉取模型列表..." : "正在测试上游连接...");
      testBtn.disabled = true;
      fetchModelsBtn.disabled = true;
      return apiFetch("/api/config/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      })
        .then(function (res) {
          var d = res.json || {};
          if (!res.ok || !d.ok) {
            showMsg(formMsg, "err", (d.message || d.error || ("探测失败 HTTP " + res.status)) + (typeof d.latencyMs === "number" ? " (" + d.latencyMs + "ms)" : ""));
            return;
          }
          var models = Array.isArray(d.models) ? d.models : [];
          if (models.length > 0) {
            modelSelect.innerHTML = "";
            var ph = document.createElement("option");
            ph.value = "";
            ph.textContent = "选择模型（共 " + models.length + " 个）...";
            modelSelect.appendChild(ph);
            for (var i = 0; i < models.length; i++) {
              var opt = document.createElement("option");
              opt.value = models[i];
              opt.textContent = models[i];
              if (models[i] === modelNameInput.value.trim()) opt.selected = true;
              modelSelect.appendChild(opt);
            }
            modelSelect.style.display = "block";
          } else if (populateDropdown) {
            modelSelect.style.display = "none";
          }
          showMsg(formMsg, "ok", (d.message || "连接成功") + " · " + String(d.latencyMs || 0) + "ms");
        })
        .catch(function (err) {
          showMsg(formMsg, "err", "探测请求失败：" + (err && err.message ? err.message : String(err)));
        })
        .finally(function () {
          testBtn.disabled = false;
          fetchModelsBtn.disabled = false;
        });
    }

    function saveConfig() {
      var tempVal = Number(tempInput.value);
      var payload = {
        profile: currentProfile,
        baseUrl: baseUrlInput.value.trim(),
        name: modelNameInput.value.trim(),
        temperature: isFinite(tempVal) ? tempVal : 0.2,
        keepApiKey: true
      };
      if (apiKeyInput.value.trim()) {
        payload.apiKey = apiKeyInput.value.trim();
        payload.keepApiKey = false;
      }
      saveBtn.disabled = true;
      showMsg(formMsg, "info", "正在保存配置并热重载...");
      return apiFetch("/api/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      })
        .then(function (res) {
          var d = res.json || {};
          if (!res.ok || !d.ok) {
            showMsg(formMsg, "err", "保存失败：" + (d.error || ("HTTP " + res.status)));
            return;
          }
          applyConfigData(d);
          showMsg(formMsg, "ok", "配置已保存并立即生效（无需重启网关）。");
        })
        .catch(function (err) {
          showMsg(formMsg, "err", "保存请求失败：" + (err && err.message ? err.message : String(err)));
        })
        .finally(function () {
          saveBtn.disabled = false;
        });
    }

    function writeClipboard(text, cb) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard.writeText(text).then(function () { cb(true); }, function () {
            cb(fallbackCopy(text));
          });
          return;
        }
      } catch (e) {}
      cb(fallbackCopy(text));
    }

    function setFabCopyFlash(text) {
      if (!fabCopyLabel) return;
      if (fabCopyTimer) { clearTimeout(fabCopyTimer); fabCopyTimer = null; }
      fabCopyLabel.textContent = text;
      if (collapsed) fabCopyLabel.style.display = "inline";
      fabCopyTimer = setTimeout(function () {
        fabCopyLabel.textContent = "复制";
        if (collapsed) fabCopyLabel.style.display = "none";
        fabCopyTimer = null;
      }, 2500);
    }

    function copyLastReply(fromFab) {
      if (copyReplyBtn) copyReplyBtn.disabled = true;
      if (fabCopyBtn) fabCopyBtn.disabled = true;
      return apiFetch("/api/last-reply", { method: "GET" })
        .then(function (res) {
          var d = res.json || {};
          if (!res.ok || !d.ok) {
            throw new Error((d && d.error) || ("HTTP " + res.status));
          }
          if (!d.hasReply || !d.text) {
            if (replyMeta) {
              replyMeta.className = "dsh-badge dsh-badge-muted";
              replyMeta.textContent = "暂无结果";
            }
            if (replyMsg) showMsg(replyMsg, "info", "暂无可复制结果");
            if (fromFab) setFabCopyFlash("暂无可复制结果");
            return;
          }
          var text = String(d.text);
          var count = text.length;
          writeClipboard(text, function (ok) {
            if (ok) {
              var okText = "已复制（" + count + " 字）";
              if (replyMeta) {
                replyMeta.className = "dsh-badge dsh-badge-ok";
                replyMeta.textContent = count + " 字";
              }
              if (replyMsg) showMsg(replyMsg, "ok", okText);
              setFabCopyFlash(okText);
            } else {
              if (replyMsg) showMsg(replyMsg, "err", "复制失败，请检查剪贴板权限");
              if (fromFab) setFabCopyFlash("复制失败");
            }
          });
        })
        .catch(function (err) {
          var msg = "获取结果失败：" + (err && err.message ? err.message : String(err));
          if (replyMsg) showMsg(replyMsg, "err", msg);
          if (fromFab) setFabCopyFlash("获取失败");
        })
        .finally(function () {
          if (copyReplyBtn) copyReplyBtn.disabled = false;
          if (fabCopyBtn) fabCopyBtn.disabled = false;
        });
    }

    function copyMcp() {
      if (!mcpJsonText) return;
      var done = function (ok) {
        if (ok) showMsg(mcpMsg, "ok", "已复制 MCP 配置 JSON 到剪贴板。");
        else showMsg(mcpMsg, "err", "复制失败，请手动选中上方 JSON 复制。");
        setTimeout(function () { hideMsg(mcpMsg); }, 3000);
      };
      writeClipboard(mcpJsonText, done);
    }

    function fallbackCopy(text) {
      try {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = document.execCommand && document.execCommand("copy");
        ta.remove();
        return !!ok;
      } catch (e) {
        return false;
      }
    }

    function openPanel() {
      backdrop.classList.add("open");
      loadConfig();
      loadHookStatus();
    }

    function closePanel() {
      backdrop.classList.remove("open");
    }

    fabCopyBtn.addEventListener("click", function () { copyLastReply(true); });
    fabBtn.addEventListener("click", openPanel);
    fabMin.addEventListener("click", function () {
      collapsed = !collapsed;
      fabLabel.style.display = collapsed ? "none" : "inline";
      fabCopyBtn.style.display = collapsed ? "none" : "inline-flex";
      fabBtn.classList.toggle("collapsed", collapsed);
      fabMin.textContent = collapsed ? "›" : "‹";
      updateDockVisibility();
    });
    copyReplyBtn.addEventListener("click", function () { copyLastReply(false); });
    closeBtn.addEventListener("click", closePanel);
    backdrop.addEventListener("click", function (ev) {
      if (ev.target === backdrop) closePanel();
    });
    modelSelect.addEventListener("change", function () {
      if (modelSelect.value) modelNameInput.value = modelSelect.value;
    });
    fetchModelsBtn.addEventListener("click", function () { runProbe(true); });
    testBtn.addEventListener("click", function () { runProbe(false); });
    saveBtn.addEventListener("click", saveConfig);
    copyMcpBtn.addEventListener("click", copyMcp);
    refreshStatusBtn.addEventListener("click", loadHookStatus);
    window.addEventListener("resize", function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        updateDockVisibility();
        syncBarLease();
      }, 100);
    });
    window.addEventListener("focus", function () { syncBarLease(); });
    document.addEventListener("visibilitychange", function () { syncBarLease(); });
    window.addEventListener("pagehide", function () { syncBarLease("release"); });
    window.addEventListener("beforeunload", function () { syncBarLease("release"); });
    setInterval(function () { if (host.isConnected) syncBarLease(); }, 1500);

    refreshStatusBar(null);
    updateDockVisibility();
    syncBarLease();
    loadConfig();

    document.documentElement.setAttribute("data-dsh-settings-ui", "mounted");
  } catch (err) {
    try {
      document.documentElement.setAttribute("data-dsh-settings-ui", "error:" + String(err && err.message || err).slice(0, 120));
    } catch (e) {}
  }
})();
