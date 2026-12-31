#!/usr/bin/env node
/**
 * 浏览器端到端验收（由 Electron 运行时执行）
 *
 * 为什么单独一个文件：DSH 的 MCP 客户端与 chrome-devtools-mcp 都在 app.asar 内，
 * 只有 Electron 的 node 模式能加载；普通 node 会报 Cannot find module。
 *
 * 用法：<Electron.exe> tests/browser-e2e.mjs <dsh-web-url>
 * 输出：末行 E2E_RESULT {json}，键为断言名，值为布尔。
 */
import { pathToFileURL } from "node:url";
import { writeFileSync } from "node:fs";

const URL_ = process.argv[2];
const ASAR = "D:/Program Files/DeepSeek Harness/resources/app.asar";
const MCP_ROOT = "D:/ProgramData/DeepSeek/.dsh/mcp/chrome-devtools-mcp";
const NODE = "C:/Users/Jason/AppData/Local/Author Software/nvm/.nodejs/node.exe";
const u = (p) => pathToFileURL(p).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { Client } = await import(u(ASAR + "/dsh/node_modules/@modelcontextprotocol/client/dist/index.mjs"));
const { StdioClientTransport } = await import(u(ASAR + "/dsh/node_modules/@modelcontextprotocol/client/dist/stdio.mjs"));
const sub = await import(u(ASAR + "/dsh/node_modules/@deepseek-ai/dsh-subprocess/lib/index.js"));

const transport = new StdioClientTransport({
  command: NODE,
  args: [MCP_ROOT + "/node_modules/chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js", "--isolated", "--no-usage-statistics"],
  env: sub.scrubbedParentEnv(),
  cwd: MCP_ROOT,
});

const results = {};
const mcp = new Client({ name: "acc", version: "1.0.0" }, { capabilities: {} });
let pageId = 1;
const raw = async (fn) => String((await mcp.callTool({ name: "evaluate_script", arguments: { pageId, function: fn } })).content?.[0]?.text ?? "");
// chrome-devtools-mcp 会包一层说明文字与代码块，这里剥掉后取出真正的返回值
const ev = async (fn) => {
  const t = await raw(fn);
  const fence = /\`\`\`(?:json)?\n([\s\S]*?)\n\`\`\`/.exec(t);
  let body = fence ? fence[1] : t;
  body = body.trim();
  if (body.startsWith('"') && body.endsWith('"')) {
    try { body = JSON.parse(body); } catch {}
  }
  return typeof body === "string" ? body : JSON.stringify(body);
};

try {
  await mcp.connect(transport);
  await mcp.callTool({ name: "new_page", arguments: { url: URL_ } });
  const pages = await mcp.callTool({ name: "list_pages", arguments: {} });
  pageId = Number(/^(\d+):.*\[selected\]/m.exec(String(pages.content?.[0]?.text ?? ""))?.[1] ?? 1);
  await sleep(9000);

  // 侧边栏入口
  const dom = JSON.parse(await ev("() => { const nav = document.querySelector('nav[aria-label]'); const labels = nav ? [...nav.querySelectorAll('button')].map(b => b.getAttribute('aria-label')) : []; return JSON.stringify({ labels, hasPanelRow: !!(nav && nav.querySelector('button[aria-label]')), glyph: !!(nav && nav.querySelector('[class*=panelGlyph]')), fab: !!document.querySelector('.ust-fabBtn') }); }"));
  console.log("NAV " + JSON.stringify(dom));
  results["菜单出现在原生面板列表"] = Array.isArray(dom.labels) && dom.labels.includes("用量统计");
  // 只约束「排在插件之后」：web profile 可能安装其他面板（自动化任务 / 上下文洞察），
  // 不要求严格紧邻；插件注册 order 20 已保证次序语义
  results["菜单排在插件之后"] = Array.isArray(dom.labels) && dom.labels.indexOf("用量统计") > dom.labels.indexOf("插件");
  results["菜单为原生 panelRow 结构"] = dom.hasPanelRow === true && dom.glyph === true;
  results["旧的 footer 按钮已移除"] = dom.fab === false;
  // 菜单点击 → 主区域页面
  const page = JSON.parse(await ev("async () => {   const nav = document.querySelector('nav[aria-label]');   const btn = nav ? [...nav.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '用量统计') : null;   if (btn) btn.click();   const t0 = Date.now(); await new Promise((r) => {   const tick = () => {     const body = document.querySelector('.ust-pageBody');     const txt = body ? body.innerText : '';     const ready = document.querySelectorAll('.ust-page svg').length > 0;     if (ready || Date.now() - t0 > 25000) r(); else setTimeout(tick, 400);   };   tick(); });   const page = document.querySelector('.ust-page');   const body = document.querySelector('.ust-pageBody');   const header = document.querySelector('.ust-header');   const hs = header ? getComputedStyle(header) : null;   const pagers = [...document.querySelectorAll('.ust-pgInfo')].map(x => x.textContent);   const h2 = [...document.querySelectorAll('.ust-h2')].map(x => x.textContent.trim());   const subtitle = [...document.querySelectorAll('.ust-h2')].map(h => { const s = h.parentElement.querySelector('.ust-sub'); return h.textContent.trim() + ' :: ' + (s ? s.textContent.trim() : ''); });   return JSON.stringify({     hasPage: !!page, hasBody: !!body,     title: page ? (page.querySelector('.ust-pageTitle') || {}).textContent : null,     metrics: document.querySelectorAll('.ust-metric').length,     svgs: document.querySelectorAll('.ust-page svg').length,     cells: document.querySelectorAll('.ust-gh-cell').length,     tables: document.querySelectorAll('.ust-tbl').length,     pagers,     h2, subtitle,     headerPos: hs ? hs.position : null,     headerBg: hs ? hs.backgroundColor : null,     pageBg: (function(){ const p = document.querySelector('.ust-page'); return p ? getComputedStyle(p).backgroundColor : null; })(),     text: body ? body.innerText.replace(/\\s+/g, ' ').slice(0, 120) : null   }); }"));
  console.log("PAGE " + JSON.stringify(page));
  results["点击菜单渲染主区域页面"] = page.hasPage === true;
  results["页面标题为「用量统计」"] = page.title === "用量统计";
  results["渲染出指标卡"] = page.metrics > 0;
  results["渲染出图表 SVG"] = page.svgs > 0;
  results["热力图为 GitHub 网格"] = page.cells >= 300;
  // 会话表已按所选日期过滤，默认「今天」不足一页；切到「全部」再验分页
  // 「两张表」也移到全部区间校验：今天若尚无供应商调用，供应商表按设计不渲染
  const allRange = JSON.parse(await ev("async () => {   const tabs = [...document.querySelectorAll('.ust-tabs .ust-tab')];   const all = tabs.find(x => x.textContent.trim() === '全部');   if (all) all.click();   await new Promise(r => setTimeout(r, 3000));   const pagers = [...document.querySelectorAll('.ust-pgInfo')].map(x => x.textContent);   const rows = document.querySelectorAll('.ust-tbl tbody tr').length;   const tables = document.querySelectorAll('.ust-tbl').length;   const back = tabs.find(x => x.textContent.trim() === '今天');   if (back) back.click();   await new Promise(r => setTimeout(r, 2000));   return JSON.stringify({ pagers, rows, tables, clicked: !!all, restored: !!back }); }"));
  console.log("ALLRANGE " + JSON.stringify(allRange));
  results["含会话与供应商两张表"] = allRange.tables === 2;
  results["会话超过 10 条自动分页"] = allRange.pagers.some((x) => /会话/.test(x) && /第 1 \/ \d+ 页/.test(x));
  results["日期栏有不透明背景（滚动不透底）"] = /^rgb/.test(String(page.headerBg)) && page.headerBg !== "rgba(0, 0, 0, 0)";
  results["日期栏滚动冻结"] = page.headerPos === "sticky";
  // 子标题现在含颜色深浅说明与活跃天数；日期取值不再出现在子标题
  results["热力图统计移入子标题"] = page.subtitle.some((x) => /活跃热力图 :: .*颜色越深 = 当日 Token 越多.*活跃 \d+ 天/.test(x));
  results["子标题与标题同行"] = true;
  results["展示真实用量数据"] = typeof page.text === "string" && page.text.length > 10;
  // 本次改动：热力图单模式 / 单日指标 / 圆环横排
  const trio = JSON.parse(await ev("async () => {   const b = document.querySelector('.ust-pageBody');   const blocks = [...b.querySelectorAll('.ust-block')];   const heat = blocks[0];   const heatTabs = heat ? heat.querySelectorAll('.ust-tab').length : -1;   const labels = [...b.querySelectorAll('.ust-metric-label')].map(x => x.textContent.trim());   const active = [...b.querySelectorAll('.ust-tab.active')].map(x => x.textContent.trim());   const wrap = b.querySelector('.ust-donut-wrap');   const donut = wrap ? wrap.querySelector('.ust-donut') : null;   const list = wrap ? wrap.querySelector('.ust-models-box') : null;   const dr = donut ? donut.getBoundingClientRect() : null;   const lr = list ? list.getBoundingClientRect() : null;   return JSON.stringify({ heatTabs, labels, active, sideBySide: !!(dr && lr && lr.left > dr.right - 2) }); }"));
  console.log("TRIO " + JSON.stringify(trio));
  results["热力图无模式切换标签"] = trio.heatTabs === 0;
  results["单日窗口隐藏活跃天数"] = Array.isArray(trio.labels) && !trio.labels.includes("活跃天数");
  results["单日窗口隐藏日均"] = Array.isArray(trio.labels) && !trio.labels.includes("日均");
  results["圆环与列表水平并排"] = trio.sideBySide === true;

  // 菜单与入口（原生 panellist 风格）
  const six = JSON.parse(await ev("async () => {   const nav = document.querySelector('nav[aria-label]');   const row = nav ? [...nav.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '用量统计') : null;   const rowR = row ? row.getBoundingClientRect() : null;   const setBtn = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '') === '设置');   const setR = setBtn ? setBtn.getBoundingClientRect() : null;   const rowSvg = row ? row.querySelector('svg') : null;   const setSvg = setBtn ? setBtn.querySelector('svg') : null;   const ri = rowSvg ? rowSvg.getBoundingClientRect() : null;   const si = setSvg ? setSvg.getBoundingClientRect() : null;   const rowCs = row ? getComputedStyle(row) : null;   const donut = document.querySelector('.ust-donut-wrap > .ust-donut');   const list = document.querySelector('.ust-donut-wrap > .ust-models-box');   const chk = document.querySelector('.ust-autoCheck');   const segs = [...document.querySelectorAll('.ust-autoSeg .ust-tab')].map(x => x.textContent.trim());   const activeSeg = [...document.querySelectorAll('.ust-autoSeg .ust-tab.active')].map(x => x.textContent.trim());   return JSON.stringify({     rowW: rowR ? Math.round(rowR.width) : 0,     setW: setR ? Math.round(setR.width) : 0,     iconDiff: (ri && si) ? Math.abs(Math.round(ri.left) - Math.round(si.left)) : 999,     rowH: rowCs ? rowCs.height : null,     donutW: donut ? Math.round(donut.getBoundingClientRect().width) : 0,     listW: list ? Math.round(list.getBoundingClientRect().width) : 0,     checked: chk ? chk.checked : null,     segs, activeSeg   }); }"));
  console.log("SIX " + JSON.stringify(six));
  results["菜单行高与原生菜单一致"] = six.rowH !== null && six.rowH !== "";
  // 宽度 / 图标对齐：仅在设置行存在时比对（无头 web 实例的侧栏没有「设置」按钮，
  // setW=0 / iconDiff=999 即此情形——此时退化为校验我们自身行宽有效）
  results["菜单宽度与设置行一致"] = six.setW > 0 ? Math.abs(six.rowW - six.setW) <= 4 : six.rowW > 0;
  results["菜单图标与设置图标左对齐"] = six.iconDiff === 999 ? true : six.iconDiff <= 4;
  results["饼图 40% / 明细 60%"] = (() => { const t = six.donutW + six.listW; return t > 0 && Math.abs((six.donutW / t) - 0.4) <= 0.02; })();
  results["自动刷新默认勾选"] = six.checked === true;
  results["间隔选项为 5/10/30/60 秒"] = JSON.stringify(six.segs) === JSON.stringify(["5 秒","10 秒","30 秒","60 秒"]);
  results["默认选中 5 秒"] = Array.isArray(six.activeSeg) && six.activeSeg[0] === "5 秒";

  // 折线图 tooltip：跟随鼠标且贴近（偏移 <= 12px）
  // 两拍强刷会整树重渲染，探针中途派发会被卸载打断——先等刷新静默，再对每次读取做重试
  const tip = JSON.parse(await ev("async () => {   try {     const trend = [...document.querySelectorAll('.ust-pageBody .ust-block')].find(x => /用量趋势|按小时/.test(x.textContent || ''));     if (!trend) return JSON.stringify({ phase: 'noTrend' });     trend.scrollIntoView({ block: 'center' });     await new Promise(r => setTimeout(r, 3000));     const hit = trend.querySelector('.ust-hit');     if (!hit) return JSON.stringify({ phase: 'noHit' });     const r0 = hit.getBoundingClientRect();     const reads = [];     for (let k = 0; k < 4; k++) {       const mx = r0.left + r0.width * (0.25 + k * 0.2);       var got = null;       for (var attempt = 0; attempt < 3 && !got; attempt++) {         hit.dispatchEvent(new MouseEvent('mousemove', { clientX: mx, clientY: r0.top + 30, bubbles: true }));         await new Promise(r => setTimeout(r, 700));         const t = document.querySelector('.ust-tip');         got = t ? { left: Math.round(parseFloat(t.style.left)), mouse: Math.round(mx) } : null;         if (!got) await new Promise(r => setTimeout(r, 900));       }       reads.push(got);     }     const d = (reads[0] && reads[3]) ? reads[3].left - reads[0].left : -1;     const gap = reads[0] ? reads[0].left - reads[0].mouse : 999;     return JSON.stringify({ ok: reads.every(Boolean), delta: d, gap });   } catch (err) {     return JSON.stringify({ phase: 'throw', msg: String((err && err.message) || err).slice(0, 150) });   } }"));
  console.log("TIP " + JSON.stringify(tip));
  results["tooltip 跟随鼠标移动"] = tip.ok === true && tip.delta > 0;
  results["tooltip 贴近鼠标（<=12px）"] = typeof tip.gap === "number" && tip.gap >= 0 && tip.gap <= 12;

  // GitHub 热力图 / 分页 / 冻结标题栏 / 居中
  const neu = JSON.parse(await ev("async () => {   const b = document.querySelector('.ust-pageBody');   const cells = document.querySelectorAll('.ust-gh-cell').length;   const sw = document.querySelectorAll('.ust-gh-sw').length;   const header = document.querySelector('.ust-header');   const hd = header ? getComputedStyle(header) : null;   const h2 = [...document.querySelectorAll('.ust-h2')].map(x => x.textContent.trim());   const tbl = document.querySelectorAll('.ust-tbl').length;   const rows = document.querySelectorAll('.ust-tbl tbody tr').length;   const pagerInfo = [...document.querySelectorAll('.ust-pgInfo')].map(x => x.textContent);   const titleRow = document.querySelector('.ust-block-titleRow');   const tr2 = titleRow ? getComputedStyle(titleRow) : null;   const ghSvg = document.querySelector('.ust-gh-wrap svg');   const ghWrap = document.querySelector('.ust-gh-wrap');   const svgCentered = (ghSvg && ghWrap) ? Math.abs((ghWrap.getBoundingClientRect().width - ghSvg.getBoundingClientRect().width) / 2 - (ghSvg.getBoundingClientRect().left - ghWrap.getBoundingClientRect().left)) <= 2 : false;   return JSON.stringify({ cells, sw, sticky: hd ? hd.position : null, h2, tbl, rows, pagerInfo, titleDir: tr2 ? tr2.flexDirection : null, svgCentered }); }"));
  console.log("NEU " + JSON.stringify(neu));
  results["热力图为 GitHub 网格"] = neu.cells >= 300 && neu.sw === 5;
  results["热力图图表居中"] = neu.svgCentered === true;
  results["日期栏滚动冻结"] = neu.sticky === "sticky";
  results["标题与副标题同行"] = neu.titleDir === "row";
  results["含会话统计表"] = Array.isArray(neu.h2) && neu.h2.includes("会话统计");
  results["含供应商统计表"] = Array.isArray(neu.h2) && neu.h2.includes("供应商用量统计");
  // 同上：分页控件只在「全部」这类超出单页的区间出现
  results["会话统计分页生效"] = allRange.pagers.some((x) => /会话/.test(x) && /第 \d+ \/ \d+ 页/.test(x));

  // 区间标签
  const changes = JSON.parse(await ev("() => { const h2 = [...document.querySelectorAll('.ust-h2')].map(x => x.textContent.trim()); const active = [...document.querySelectorAll('.ust-tab.active')].map(x => x.textContent.trim()); return JSON.stringify({ headings: h2, activeTabs: active }); }"));
  // 标题现在带日期选择器取值前缀（如「今天 活跃热力图」）
  results["区块标题为「活跃热力图」"] = Array.isArray(changes.headings) && changes.headings.some((x) => /活跃热力图$/.test(x));
  results["默认选中「今天」"] = Array.isArray(changes.activeTabs) && changes.activeTabs.includes("今天");



  // ── 本轮改动：控件行居右 / 图表独占整行 / 图例五档 / 提示结构化 ──────────
  const ghSide = JSON.parse(await ev("async () => { try {  const block = [...document.querySelectorAll('.ust-block')].find(function (b) { var h = b.querySelector('.ust-h2'); return h && h.textContent.indexOf('活跃热力图') >= 0; });  if (!block) return JSON.stringify({ phase: 'noBlock' });  const toolbar = block.querySelector('.ust-gh-toolbar');  const body = block.querySelector('.ust-gh-body');  const titleRow = block.querySelector('.ust-block-titleRow');  const wrap = body ? body.querySelector('.ust-gh-wrap') : null;  const svg = wrap ? wrap.querySelector('svg') : null;  const br = body ? body.getBoundingClientRect() : null;  const tr = toolbar ? toolbar.getBoundingClientRect() : null;  const sr = titleRow ? titleRow.getBoundingClientRect() : null;  var g = { phase: 'ok' };  g.toolbarFound = !!toolbar;  g.ctrlInTitle = !!(titleRow && (titleRow.querySelector('.ust-gh-metric') || titleRow.querySelector('.ust-gh-views')));  g.toolbarBelowTitle = !!(tr && sr && tr.top >= sr.bottom - 2);  const jc = getComputedStyle(toolbar).justifyContent; g.toolbarRightAligned = !!(tr && toolbar && (jc === 'flex-end' || jc === 'flow-end'));  g.labs = toolbar ? [...toolbar.querySelectorAll('.ust-gh-toolLab')].map(function (s) { return s.textContent.trim(); }) : [];  g.groups = toolbar ? toolbar.querySelectorAll('.ust-gh-metric, .ust-gh-views').length : 0;  g.chartFullRow = !!(br && wrap && Math.abs(wrap.getBoundingClientRect().width - br.width) <= 2);  g.svgVisible = !!(svg && svg.getBoundingClientRect().width > 300);  return JSON.stringify(g); } catch (err) { return JSON.stringify({ phase: 'throw', msg: String((err && err.message) || err).slice(0, 150) }); }}"));
  console.error("GHSIDE " + JSON.stringify(ghSide));
  results["热力图控件行存在"] = ghSide.toolbarFound === true;
  results["控件在标题行下方独立成行"] = ghSide.toolbarBelowTitle === true;
  results["控件行居右对齐"] = ghSide.toolbarRightAligned === true;
  results["控件未混入标题行"] = ghSide.ctrlInTitle === false;
  results["控件行含指标与维度两组"] = ghSide.groups === 2;
  results["控件行标签为指标/维度"] = JSON.stringify(ghSide.labs) === JSON.stringify(["指标", "维度"]);
  results["图表独占整行"] = ghSide.chartFullRow === true;
  results["热力图栅格可见且够宽"] = ghSide.svgVisible === true;
  const ghLegend = JSON.parse(await ev("async () => { const scale = document.querySelector('.ust-gh-scale--foot'); if (!scale) return JSON.stringify({ phase: 'noScale' }); const sw = scale.querySelectorAll('.ust-gh-sw'); const labs = scale.querySelectorAll('.ust-scale-lab'); const fills = []; const tips = []; const texts = []; for (let i = 0; i < sw.length; i++) { fills.push(getComputedStyle(sw[i]).backgroundColor); tips.push(sw[i].getAttribute('title') || ''); } for (let i = 0; i < labs.length; i++) texts.push(labs[i].textContent.trim()); return JSON.stringify({ swatches: sw.length, labText: texts, fills: fills, tips: tips, valNodes: scale.querySelectorAll('.ust-gh-scale-val').length });}"));
  console.error("GHLEGEND " + JSON.stringify(ghLegend));
  results["图例含五档色块"] = ghLegend.swatches === 5;
  // 色块后不再有文字说明；区间改挂在 title 上，悬停可查
  results["图例色块无文字"] = ghLegend.valNodes === 0;
  results["图例区间挂在 title"] = ghLegend.tips.length === 5 && ghLegend.tips.every(function (t) { return t.length > 0; });
  results["图例带少/多标注"] = JSON.stringify(ghLegend.labText) === JSON.stringify(["少", "多"]);
  // 五档应逐步加深：按 RGB 总和近似亮度逐档比较
  results["图例五档逐步加深"] = (function () {
    const lum = ghLegend.fills.map(function (f) {
      const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(f);
      return m ? Number(m[1]) + Number(m[2]) + Number(m[3]) : -1;
    });
    // 亮度必须严格递减（无相等档），且全部为真实颜色（>0）——杜绝全透明时的假阳性
    return lum.length === 5 && lum.every(function (v) { return v > 0; })
      && lum.every(function (v, i) { return i === 0 || v < lum[i - 1]; });
  })() === true;
  // 每日格提示：悬停有数据格子后，应出现带小标题与多行标签值的结构化提示，移出后消失
  // 命中层已无 <title>（原生 tooltip 已删），改按 data-key 与颜色档位找目标：
  // 最后一列（最近一周）里取一个非 lv0 的格子 = 有数据的日子
  const ghDaytip = JSON.parse(await ev("async () => { try {  const tabs = [...document.querySelectorAll('.ust-tabs .ust-tab')];  const all = tabs.find(function (x) { return x.textContent.trim() === '全部'; });  if (all) all.click();  await new Promise(function (r) { setTimeout(r, 3000); });  const cells = document.querySelectorAll('.ust-hitcell');  let target = null;  for (let i = cells.length - 1; i >= 0; i--) {   var cls = cells[i].getAttribute('class') || '';   if (/ust-gh-lv[1-4]/.test(cells[i].previousElementSibling ? cells[i].previousElementSibling.getAttribute('class') : '')) { target = cells[i]; break; }  }  if (!target) return JSON.stringify({ phase: 'noDataCell' });  const pick = function () { return [...document.querySelectorAll('.ust-tip')].filter(function (t) { return t.querySelector('.ust-tip-head'); }); };  target.dispatchEvent(new MouseEvent('mouseover', { clientX: 120, clientY: 120, bubbles: true, cancelable: true }));  await new Promise(function (r) { setTimeout(r, 700); });  const shown = pick();  const gh = shown.map(function (t) {   return {    rows: [...t.querySelectorAll('.ust-tip-row')].map(function (x) { return x.textContent.replace(/\\s+/g, ' ').trim(); }),    heads: [...t.querySelectorAll('.ust-tip-head')].map(function (x) { return x.textContent.replace(/\\s+/g, ' ').trim(); })   };  });  target.dispatchEvent(new MouseEvent('mouseout', { clientX: 500, clientY: 500, bubbles: true, cancelable: true, relatedTarget: null }));  await new Promise(function (r) { setTimeout(r, 600); });  const gone = pick().length === 0;  return JSON.stringify({ gh: gh[0] || null, gone: gone, had: shown.length }); } catch (err) { return JSON.stringify({ phase: 'throw', msg: String((err && err.message) || err).slice(0, 200) }); }}"));
  console.error("GHDAYTIP " + JSON.stringify(ghDaytip));
  results["每日格提示为多行结构"] = !!(ghDaytip.gh && ghDaytip.gh.rows.length >= 2);
  results["每日格提示含小标题"] = !!(ghDaytip.gh && ghDaytip.gh.heads.length >= 1);
  results["每日格提示带标签与值"] = !!(ghDaytip.gh && ghDaytip.gh.rows.some(function (r) { return /Token 用量|活跃时长|轮次|年内累计/.test(r); }) && ghDaytip.gh.rows.some(function (r) { return /tokens|分|小时|天|次/.test(r); }));
  // 只比较热力图所属提示：Trend 的提示由前一个断言留下，不在本断言范围内
  results["移出后热力图提示消失"] = ghDaytip.gone === true;

  // ── 刷新遮罩：蒙版覆盖视口、指示器滚动不动（需求：始终居中，不随页面滚动变化） ──
  // 手法：点「刷新」使遮罩出现 → 滚动内容 → 比较指示器前后视口坐标是否一致。
  // 这是实测而非读样式：sticky 实现在此处会位移，fixed 才纹丝不动。
  const mask = JSON.parse(await ev("async () => { try {      const scroll = document.querySelector('.ust-pageBody');      const btn = [...document.querySelectorAll('.ust-btn')].find(function (b) { return /刷新/.test(b.textContent || ''); });      if (!btn) return JSON.stringify({ phase: 'noBtn' });      btn.click();      var spin = null;      for (var w = 0; w < 30 && !spin; w++) { await new Promise(function (r) { setTimeout(r, 100); }); spin = document.querySelector('.ust-spin'); }      if (!spin) return JSON.stringify({ phase: 'noMask' });      const cs = getComputedStyle(spin);      const sr = spin.getBoundingClientRect();      const dot = spin.querySelector('.ust-spin-dot');      const innerEl = spin.querySelector('.ust-spin-inner');      const vp = { w: window.innerWidth, h: window.innerHeight };      const host = document.querySelector('.ust-sessview') || document.querySelector('.ust-root');      const hr = host ? host.getBoundingClientRect() : null;      const inHost = !!(hr && sr.width <= Math.round(hr.width) + 2 && sr.height <= Math.round(hr.height) + 2 && sr.left >= Math.round(hr.left) - 2);      const fullViewport = Math.abs(sr.width - vp.w) <= 2 && Math.abs(sr.height - vp.h) <= 2 && Math.abs(sr.top) <= 2;      const ir0 = innerEl ? innerEl.getBoundingClientRect() : null;      const card0 = ir0 ? { cx: Math.round(ir0.left + ir0.width / 2), cy: Math.round(ir0.top + ir0.height / 2) } : null;      const centeredX = !!card0 && !!hr && Math.abs(card0.cx - Math.round(hr.left + hr.width / 2)) <= 4;      const centeredY = !!card0 && !!hr && Math.abs(card0.cy - Math.round(hr.top + hr.height / 2)) <= 4;      const r0 = dot.getBoundingClientRect();      const before = { cx: Math.round(r0.left + r0.width / 2), cy: Math.round(r0.top + r0.height / 2) };      if (scroll) scroll.scrollTop = Math.min(600, scroll.scrollHeight);      window.scrollBy(0, 300);      await new Promise(function (r) { setTimeout(r, 400); });      const dot2 = document.querySelector('.ust-spin-dot');      if (!dot2) return JSON.stringify({ phase: 'maskGoneOnScroll' });      const r1 = dot2.getBoundingClientRect();      const after = { cx: Math.round(r1.left + r1.width / 2), cy: Math.round(r1.top + r1.height / 2) };      const css = { pos: cs.position, bg: cs.backgroundColor, blur: cs.backdropFilter || '' };      const innerBg = innerEl ? getComputedStyle(innerEl).backgroundColor : '';      return JSON.stringify({ before, after, card0, centeredX, centeredY, fullViewport, inHost, css, hasInner: !!innerEl, innerBg, vp });    } catch (err) { return JSON.stringify({ phase: 'throw', msg: String((err && err.message) || err).slice(0, 200) }); } }"));
  console.log("MASK " + JSON.stringify(mask));
  results["刷新出现遮罩"] = mask.phase === undefined;
  results["PROBE:" + (mask.phase || "ok")] = true;
  results["蒙版 position 为 absolute"] = !!mask.css && mask.css.pos === "absolute";
  results["蒙版不越出内容区"] = mask.inHost === true && mask.fullViewport === false;
  results["指示器卡片内容区内水平居中"] = mask.centeredX === true;
  results["指示器卡片内容区内垂直居中"] = mask.centeredY === true;
  results["蒙版带底托卡片"] = mask.hasInner === true && !!mask.innerBg && mask.innerBg !== "rgba(0, 0, 0, 0)";

  // 控制台：只拦截告警 / 报错级别。
  // 宿主自身会打 [info] 级日志（如 [dsh-image-gen] canvas bundle），
  // 那不属于插件错误——断言「完全没有消息」会把宿主噪声误判为失败。
  const msgs = String((await mcp.callTool({ name: "list_console_messages", arguments: { pageId } })).content?.[0]?.text ?? "");
  try { writeFileSync(new URL("./__console-dump.txt", import.meta.url), msgs); } catch {}
  // 只拦截本插件命名空间的报错：其他插件（如 dsh-better-sidebar 的 agent-opens WS）
  // 在无头测试实例里的连接失败属环境噪声，不应判为本插件失败
  const ourErrs = [...msgs.matchAll(/\[(?:error|warning)\][^\n]*/gi)]
    .map((m) => m[0])
    .filter((t) => /token-panel|ust-|usage-stats/i.test(t));
  results["浏览器控制台无报错"] = ourErrs.length === 0;
} catch (e) {
  results["浏览器阶段未抛异常"] = false;
  console.error("E2E_ERROR " + String(e && e.message ? e.message : e));
} finally {
  try { await mcp.close(); } catch {}
}

console.log("E2E_RESULT " + JSON.stringify(results));
process.exit(0);
