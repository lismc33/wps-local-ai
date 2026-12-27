// entitlement-stub.mjs — 网关统一权益桩（stage42 / 任务 1）
// 目标：把 WPS 12.1.0.30323 各 AI 入口（Excel「AI 写公式 / AI 条件格式」、PDF「全文总结 / 划词解释」等）
// 在 Webview JS 层的权益前置校验统一放行（授权档位模拟，硬约束明确允许；不改 WPS 安装目录、
// 不动 hosts / 证书 / 系统代理、不读不传 wps_sid / Cookie、日志脱敏）。
//
// 覆盖路由（由 server.mjs 在 isEtAiPath / isWppAiPath / isPdfAiPath 与 PASSTHROUGH 兜底之前注册）：
//   1) POST /privilege_auth/v2/can_use
//      前端消费点（静态实测）：
//        - kpdfaigcbox\res\dist\entry.js @258989 / kwebaipdfinsight\entry.js @163712：
//          `t.data.is_post_auth`、`updateCheckAiAccessRes` 读取
//          {ai_available, reason_code, limit_code, last_reason_code, is_sign_privacy, msg, company_id, is_post_auth,
//           tiance = t.data.check_flow_ext?.tiance || {}}，
//          放行条件 `ai_available && reason_code < 2000`，否则 renderDialog() 弹权益 iframe。
//        - ketaitoolbox\toolbox-common.js @1067526 [checkAtomicPrivilege]：
//          `v = !!ai_available && !!reason_code && reason_code < 2000`。
//   2) /privilege_auth/v2/* 其它子路径：同信封兼容响应 + unhandledPrivilegePath 日志。
//   3) /office/v5/ai/ingress/privilege/*：字段与 stage38 et-bridge 完全一致
//      （reason_code:1001, can_continue:true, has_privilege:true, is_agree:true, success:true）。
//   4) /office/v5/ai/ext/config/function_list：真实兼容结构。前端解析（静态实测）：
//        - kwpsaigc\mui\default\distv2\common.js requestPresetConfig：`0 === o.code ? o.data : null`，
//          消费 `data.list`（conf_symbol pc_wps_decision / mac_wps_decision，conf_filters.conf_version）；
//        - kpdfaigcbox entry.js @566095：`i.data` + i18n 归一化后取 `a.list`（conf_symbol pc_pdf_decision）；
//        - ketaiselectcontent\...\entry.js：同 `data.list`。
//      data 形状以内嵌默认模板为权威来源（gateway\.cache\stage42\entry_cfg_687822.json，自
//      kpdfaigcbox entry.js @687822 JSON.parse 提取，含 list / list_view_rule_configs /
//      conf_source_info / i18n），并补充 functions（逐项 is_open:true, has_privilege:true）、
//      vip:false、need_pay:false 与 conf_symbol/conf_filters 回显。
//   5) /office/v5/ai/user_profile/preference_settings/list：code:0 兼容空对象。
//   6) /vas_user_credit/*（stage45）：kcopilotentrylite 额度上报兼容桩，返回 {code:0,result:"success",msg:"",data:{}}。
//
// 加密兼容：请求带 x-encryption-* 头时按 ai-encryption.mjs 解密取参（解析失败不阻断）、
// 响应按同 ctx 加密（can_use 实际为明文 JSON，此处仅为不 500 的兜底）。
// 开关：环境变量 DSH_ENTITLEMENT_STUB=0 时 server.mjs 跳过本模块（回退官方逻辑，用于对照）。

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const TEMPLATE_PATH = process.env.DSH_ENTITLEMENT_TEMPLATE
  || fileURLToPath(new URL("./.cache/stage42/entry_cfg_687822.json", import.meta.url));
// stage48: bundled read-only copy so a fresh install / release snapshot (which excludes .cache)
// still serves the full function_list shape without any network or WPS install access.
const BUNDLED_TEMPLATE_PATH = fileURLToPath(new URL("./stage42_template/entry_cfg_687822.json", import.meta.url));

let templateCache = null;

async function loadTemplate() {
  if (templateCache !== null) return templateCache;
  for (const p of [TEMPLATE_PATH, BUNDLED_TEMPLATE_PATH]) {
    try {
      templateCache = JSON.parse(await readFile(p, "utf8"));
      return templateCache;
    } catch { /* try next candidate */ }
  }
  templateCache = null; // 模板缺失时降级为最小兼容结构，绝不 500
  return templateCache;
}

export function isEntitlementPath(pathname) {
  return (
    pathname === "/privilege_auth/v2/can_use" ||
    pathname.startsWith("/privilege_auth/v2/") ||
    pathname.startsWith("/privilege_auth/") ||
    pathname.startsWith("/vas_user_credit/") ||
    pathname.startsWith("/vas_user_trial/") ||
    pathname.startsWith("/office/v5/ai/ingress/privilege/") ||
    pathname.startsWith("/download/beautify/v2/delay/") ||
    pathname === "/office/v5/ai/ext/config/function_list" ||
    pathname === "/office/v5/ai/user_profile/preference_settings/list" ||
    pathname.startsWith("/office/v5/ai/user_profile/preference_settings/")
  );
}

/** can_use 放行档位：ai_available && reason_code<2000 必须成立；字段逐一对应前端 updateCheckAiAccessRes。 */
function buildCanUseData() {
  return {
    ai_available: true,
    reason_code: 1001,
    can_continue: true,
    has_privilege: true,
    is_agree: true,
    success: true,
    is_post_auth: false,
    is_sign_privacy: true,
    limit_code: 0,
    last_reason_code: 0,
    company_id: 0,
    is_open_trial: false,
    msg: "",
    check_flow_ext: { tiance: { show: false, need_auth: false } }
  };
}

/** 非 can_use 的 /privilege_auth/v2/* 兼容档位（至少含前端判定所需的四个字段）。 */
function buildCompatPrivilegeData() {
  return {
    ai_available: true,
    reason_code: 1001,
    can_continue: true,
    has_privilege: true,
    is_agree: true,
    success: true,
    limit_code: 0,
    last_reason_code: 0,
    is_post_auth: false,
    is_sign_privacy: true,
    check_flow_ext: { tiance: { show: false, need_auth: false } }
  };
}

/** stage59：校对专用权益档。
 * 原生消费点（kproofreadcmd.dll KProofreadAuthNetwork::onHttpDone 静态实测）：
 *   1) 顶层 result === "ok"（否则记 "Get AI proofread privilege result not ok"）；
 *   2) data.pay 为数组，逐项取 { privilege_id, value, consumed }：
 *      value 累计为授权字数（authwordscount），consumed 累计为已用字数（checkwordscount），
 *      授权余量 <= 0 时前端报「The authorized word count has been exhausted」并弹权益窗；
 *   3) 权益查询入口：intention_code=wps_wps_generate_doccorrect（kwpsaigc.dll）等。
 * 这里发放大额度本地授权（value=1000000000, consumed=0），不伪造登录、不碰真实账号。 */
function buildProofreadPrivilegeEnvelope(intentionCode) {
  return {
    code: 0,
    result: "ok",
    msg: "",
    data: {
      pay: [
        {
          privilege_id: "dsh_local_proofread_unlimited",
          value: 1000000000,
          consumed: 0
        }
      ],
      privileges: [
        {
          privilege_id: "dsh_local_proofread_unlimited",
          value: 1000000000,
          consumed: 0
        }
      ],
      ai_available: true,
      has_privilege: true,
      reason_code: 1001,
      limit_code: 0,
      limit_msg: "",
      is_post_auth: false,
      is_sign_privacy: true,
      can_continue: true,
      success: true,
      intention_code: String(intentionCode || ""),
      ai_word_count: 1000000000,
      ai_preview_word_count: 1000000000,
      ai_popup_word_count: 1000000000,
      ai_max_slice_word_count: 10000000,
      level_list: [],
      client_ability_level_list: [],
      paymodel: { mode: "none", src_list: [] }
    }
  };
}

/** ingress/privilege/*：与 stage38 et-bridge.mjs 完全一致的字段（不破坏 stage38 自测）。 */
function buildIngressPrivilegeData() {
  const flowId = `dsh-flow-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    reason_code: 1001,
    can_continue: true,
    can_use: true,
    has_privilege: true,
    is_agree: true,
    success: true,
    deduct_result: true,
    flow_id: flowId,
    remain_value: 999,
    remain_times: 999,
    preview_times: 999,
    total_value: 999,
    used_value: 0
  };
}

/** 从模板 list 树收集 type==="function" 项，逐项补 is_open / has_privilege / visible。 */
function collectFunctions(items) {
  const out = [];
  const walk = (list) => {
    if (!Array.isArray(list)) return;
    for (const it of list) {
      if (!it || typeof it !== "object") continue;
      if (it.type === "function" && it.key) {
        out.push({
          key: String(it.key),
          label: String(it?.display_params?.label || it.key),
          icon: it?.display_params?.icon ? String(it.display_params.icon) : "",
          intention_code: String(it?.function_params?.intention_code || ""),
          is_open: true,
          has_privilege: true,
          visible: true
        });
      }
      if (Array.isArray(it.children)) walk(it.children);
    }
  };
  walk(items);
  return out;
}

export async function handleEntitlement(req, res, pathname, deps) {
  try {
    const isRead = req.method === "GET" || req.method === "HEAD";
    const rawText = isRead ? "" : await deps.readText(req);
    let body = {};
    let encCtx = null;
    if (rawText && req.headers["x-encryption-algorithm"]) {
      try {
        const dec = await deps.decryptRequest(req, rawText);
        if (dec?.body) body = dec.body;
        if (dec?.ctx) encCtx = dec.ctx; // 解密成功才回加密包；失败按明文兼容
      } catch { /* 明文兜底 */ }
    }
    if (!encCtx && rawText) {
      try { body = JSON.parse(rawText); } catch { body = {}; }
    }

    /* stage43：与 server.mjs apiWpsCompose / apiHistory 的加密回包一致——整包 JSON.stringify(payload)
     * 加密后直接 res.end(enc)，不再出现 {...payload, data:<enc>} 包装。 */
    const finish = (payload, status = 200) => {
      if (encCtx && (encCtx.algorithm === "AESGCM" || pathname.startsWith("/office/v5/ai/ingress/privilege/"))) {
        // stage64: 原生 kaichatclient.DLL (AESGCM) 与 ketaitoolbox (/office/v5/ai/ingress/privilege/*)
        // 期望单行 JSON 外壳 + 加密的 data 字段（与 apiHistory / et-bridge 一致）；/privilege_auth/v2/* 保持整包 AESCBC 兼容 stage42
        const inner = JSON.stringify(payload?.data ?? {});
        const encData = deps.encryptResponse(inner, encCtx);
        if (encData) {
          const out = JSON.stringify({
            code: payload?.code ?? 0,
            result: payload?.result || "ok",
            msg: payload?.msg ?? "",
            data: encData
          });
          res.writeHead(status, {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": "*"
          });
          return res.end(out);
        }
      }
      if (encCtx) {
        const text = JSON.stringify(payload, null, 2);
        const enc = deps.encryptResponse(text, encCtx);
        if (enc) {
          res.writeHead(status, {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": "*"
          });
          return res.end(enc);
        }
      }
      return deps.sendJson(res, status, payload);
    };

    /* 1) POST /privilege_auth/v2/can_use —— Webview JS (data.*) 与原生 kcopilotentrylite.dll (顶层字段 + result:"ok") 双兼容放行档位 */
    if (pathname === "/privilege_auth/v2/can_use") {
      if (typeof deps.log === "function") deps.log("can_use -> grant (ai_available=true reason_code=1001)");
      const d = buildCanUseData();
      return finish({ code: 0, result: "ok", msg: "", ...d, data: d });
    }

    /* 1a) stage59：POST /privilege_auth/v2/auth_query —— KProofreadAuthNetwork 专用解析器
     * （result=="ok" + data.pay[] 的 privilege_id/value/consumed）。校对插件（kproofreadcmd*.dll）
     * 在 deliverUserTrial 之后的 refreshPrivilegeAfterDeliver 也走此路径（vas 域，经 hook 改写到网关），
     * 一律返回校对权益档（含 pay 大额度），使 updatePrivilege status=0，杜绝「权益提示」弹窗。 */
    if (pathname === "/privilege_auth/v2/auth_query") {
      if (typeof deps.log === "function") {
        deps.log(`auth_query -> proofread grant (intention=${String(body?.intention_code || "")}, pay[value=1000000000])`);
      }
      return finish(buildProofreadPrivilegeEnvelope(body?.intention_code));
    }

    /* 2a) stage59：校对权益查询（auth_query 等按 intention_code 识别）。body.intention_code 命中
     * 校对族（doccorrect/aispellcheck/official_review/greview 等）时返回原生 KProofreadAuthNetwork
     * 期望的 result:"ok" + data.pay[] 结构，杜绝「权益提示：WPS校对为会员功能…」弹窗。
     * 注意：必须位于 2) 通用 /privilege_auth/v2/* 兼容档位之前。 */
    if (
      pathname.startsWith("/privilege_auth/") &&
      /doccorrect|aispellcheck|proofread|official_review|greview|ai_spellcheck/i.test(
        String(body?.intention_code || "") + String(body?.privilegeId || "") + String(body?.paid_features || "")
      )
    ) {
      if (typeof deps.log === "function") {
        deps.log(`proofread privilege ${pathname} intention=${String(body?.intention_code || "")} -> grant (pay[privilege_id=dsh_local_proofread_unlimited value=1000000000])`);
      }
      return finish(buildProofreadPrivilegeEnvelope(body?.intention_code));
    }

    /* 2) /privilege_auth/v2/* 其它子路径：兼容档位（顶层 + data 双兼容）+ unhandledPrivilegePath 标记 */
    if (pathname.startsWith("/privilege_auth/v2/")) {
      if (typeof deps.log === "function") deps.log("unhandledPrivilegePath " + pathname + " -> compat grant");
      const d = buildCompatPrivilegeData();
      return finish({ code: 0, result: "ok", msg: "", ...d, data: d });
    }

    /* 2b) /vas_user_credit/*（stage45：kcopilotentrylite 额度上报兼容桩；不读 Cookie，日志只记路径） */
    if (pathname.startsWith("/vas_user_credit/")) {
      if (typeof deps.log === "function") deps.log("vas_user_credit " + pathname + " -> ok");
      return finish({ code: 0, result: "success", msg: "", data: {} });
    }

    /* 2c) stage59：/vas_user_trial/* —— 校对试用发放（kproofreadcmd.dll KProofreadAuth::deliverUserTrial）。
     * 实机证据：点「开始修改」→ POST /vas_user_trial/v1/deliver -> 404 -> 权益弹窗
     * （「WPS校对为会员功能…」大会员/超级会员表格）。
     * DLL 解析链（onDeliverUserTrialDone_internal 静态实测）：
     *   顶层 result === "ok" → data.trial_code → data.list[] → 逐项 privilege_id/period_type/period_value/value；
     *   成功日志 "deliverUserTrial success, trialCode:%1, privileges:%2"。
     * 返回 data.list 大额度授权（不伪造登录、不碰真实账号）。 */
    if (pathname.startsWith("/vas_user_trial/")) {
      if (typeof deps.log === "function") deps.log(`vas_user_trial ${pathname} -> deliver trial (trial_code=dsh_local_trial, list=[dsh_local_proofread_unlimited])`);
      /* KProofreadAuth::onDeliverUserTrialDone_internal 静态实测：
       *   result=="ok" 且 code==0xf4240(1000000) 才走 data.trial_code/data.list 解析（否则 deliverUserTrial fail）。 */
      return finish({
        code: 1000000,
        result: "ok",
        msg: "",
        data: {
          trial_code: "dsh_local_trial",
          list: [
            {
              privilege_id: "dsh_local_proofread_unlimited",
              period_type: 1,
              period_value: 36500,
              value: 1000000000
            }
          ]
        }
      });
    }

    /* 3) /office/v5/ai/ingress/privilege/* —— 字段与 et-bridge 一致 */
    if (pathname.startsWith("/download/beautify/v2/delay/")) {
      const flowId = `dsh-flow-${Date.now()}`;
      if (typeof deps.log === "function") deps.log(`delay_deduction ${pathname} -> ok (flow_id=${flowId})`);
      return finish({
        code: 0,
        result: "ok",
        msg: "",
        data: { flow_id: flowId, can_continue: true, has_privilege: true, success: true }
      });
    }

    if (pathname.startsWith("/office/v5/ai/ingress/privilege/")) {
      return finish({ code: 0, result: "success", msg: "", data: buildIngressPrivilegeData() });
    }

    /* 4) /office/v5/ai/ext/config/function_list —— 全部功能启用的真实兼容结构 */
    if (pathname === "/office/v5/ai/ext/config/function_list") {
      const tpl = await loadTemplate();
      const p = tpl && typeof tpl === "object" && tpl.p && typeof tpl.p === "object" ? tpl.p : (tpl || {});
      const list = Array.isArray(p.list) ? p.list : [];
      const confSymbol = String(body?.conf_symbol || "");
      const confFilters = body?.conf_filters && typeof body.conf_filters === "object" ? body.conf_filters : {};
      const data = {
        ...p,
        list,
        functions: collectFunctions(list),
        conf_symbol: confSymbol,          // 回显，前端需要时直接可读
        conf_filters: confFilters,
        i18n_lang: String(body?.i18n_lang || body?.lang || "zh-CN"),
        vip: false,
        need_pay: false,
        is_open: true,
        has_privilege: true
      };
      if (!list.length && typeof deps.log === "function") {
        deps.log("function_list template missing -> minimal compat list (check gateway/.cache/stage42)");
      }
      return finish({ code: 0, result: "success", msg: "", data });
    }

    /* 5) /office/v5/ai/user_profile/preference_settings/list —— code:0 兼容空对象 */
    if (pathname.startsWith("/office/v5/ai/user_profile/preference_settings/")) {
      return finish({ code: 0, result: "success", msg: "", data: {} });
    }

    /* 兜底（isEntitlementPath 已过滤，理论上不可达）：兼容放行档位 */
    return finish({ code: 0, result: "success", msg: "", data: buildCompatPrivilegeData() });
  } catch (e) {
    /* 绝不 500：任何异常都降级为兼容放行档位 */
    return deps.sendJson(res, 200, {
      code: 0,
      result: "success",
      msg: "",
      data: { ...buildCompatPrivilegeData(), degraded: true, error: String(e && e.message).slice(0, 160) }
    });
  }
}
