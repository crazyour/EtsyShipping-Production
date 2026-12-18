// Run against the local UI only. All API requests use in-memory fixtures.
import assert from "node:assert/strict";
import { sharedFixture, routeWorkspace, exampleOrder } from "./shared-fixture.mjs";
import { emptyWorkspace } from "../dist/workspace-sharing.js";
import { workspacePrefix } from "../lib/shared-workspace.mjs";
import { currentFreightPeriod } from "../dist/store-freight.js";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
try {
  const context = await browser.newContext();
  const data = emptyWorkspace();
  data.orders.push({ ...exampleOrder, id: "ORD-BROWSER", number: "TEST-01", status: "待选物流",
    craftCategory: "未分类", sku: "BM-01", phone: "15551234567", state: "WA" });
  data.orders.push({ ...exampleOrder, id: "ORD-CUSTOM", number: "CUSTOM-01", status: "待选物流",
    craftCategory: "未分类", sku: "", country: "GB", address2: "Unit 2", city: "London", buyerName: "Sam Walker", postal: "SW1A 1AA",
    product: "Custom wall decor", stockStatus: "缺货" });
  data.customsCategories.push({ id: "C-01", name: "书签", englishName: "Brass bookmark", hsCode: "830629",
    material: "Brass", usage: "Decoration", value: 12, currency: "USD", enabled: true });
  const shared = sharedFixture();
  shared.values.set(workspacePrefix() + ":data", JSON.stringify(data));
  await routeWorkspace(context, shared);
  let usdRate = "7.00000000";
  await context.route("**/api/exchange-rates", (route) => route.fulfill({
    json: { date: "2026-12-16", rates: { USD: usdRate, CNY: "1.00000000" } },
  }));
  await context.route("**/api/bridge?*", (route) => route.fulfill({ json: { siteAdminConfigured: true, admin: true, userName: "admin" } }));
  await context.route("**/api/logistics", (route) => route.fulfill({ json: { providers: [
    { id: "jiehang", name: "杰航国际", configured: true, fields: [] },
    { id: "fourpx", name: "递四方 4PX", configured: true, fields: [] },
  ] } }));
  const submitted = [], errors = [];
  const labelPage = await context.newPage();
  await labelPage.setContent("<h1>Test label</h1><p>TS-TEST</p>");
  const pdf = await labelPage.pdf({ width: "100mm", height: "100mm" });
  const tallPdf = await labelPage.pdf({ width: "100mm", height: "150mm" });
  await labelPage.close();
  let labels = 0, customShipment, customQueries = 0;
  await context.route("**/api/live-shipment?paperOptions=*", (route) => route.fulfill({ json: {
    papers: [{ code: "LABEL(100*100)", name: "泰嘉短版" }],
  } }));
  await context.route("**/api/live-shipment?label=*", (route) => {
    labels++;
    if (customShipment && new URL(route.request().url()).searchParams.get("label") === customShipment)
      return route.fulfill({ contentType: "application/pdf", body:
        ["100-100", "code:LABEL(100*100)"].includes(new URL(route.request().url()).searchParams.get("paper")) ? pdf : tallPdf });
    return route.fulfill({ contentType: "image/png", body: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") });
  });
  await context.route("**/api/live-shipment", async (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "channels") return route.fulfill({ json: { channels: [{ name: "小包", code: "JH001" }] } });
    submitted.push(body);
    const { data } = await shared.service.read();
    if (body.action === "syncReturnNumbers") {
      const { result } = await shared.service.mutate({ action: "recordCarrierSync", operationId: crypto.randomUUID(),
        revision: data.revision, args: [body.shipmentId, data.returns.some((r) => r.shipmentId === body.shipmentId)
          ? { tracking: "TS-WAY-02", lastMile: "001234567890GB" }
          : { tracking: "TRACK-UPDATED", lastMile: "000111GB" }] }, "admin", true);
      return route.fulfill({ json: result });
    }
    if (body.action === "syncShipment") {
      const checkedAt = new Date().toISOString();
      const { result } = await shared.service.mutate({ action: "recordCarrierSync", operationId: crypto.randomUUID(),
        revision: data.revision, args: [body.shipmentId, {
          checkedAt, issues: [], tracking: "TRACK-UPDATED", lastMile: "LOCAL-GB-1234",
          bill: { checkedAt, currency: "CNY", freight: "28.39", extra: "3.20", total: "31.59", settlementKg: "0.043", items: [
            { name: "运费", amount: "28.39" }, { name: "其他费用", amount: "3.20" },
          ] },
          scans: [{ time: "2026-12-17 10:00", location: "London", text: "已交当地派送" }],
        }] }, "admin", true);
      return route.fulfill({ json: result });
    }
    if (body.action === "refreshTracking") {
      if (body.shipmentId === customShipment && ++customQueries === 1)
        return route.fulfill({ status: 422, json: { error: "泰嘉暂未生成追踪号" } });
      await shared.service.mutate({ action: "updateLiveTracking", operationId: crypto.randomUUID(),
        revision: data.revision, args: [body.shipmentId, "TRACK-UPDATED"] }, "admin", true);
      return route.fulfill({ json: { tracking: "TRACK-UPDATED" } });
    }
    const cancel = body.action === "cancelLive";
    const { result } = await shared.service.mutate({
      action: cancel ? "cancelLiveShipment" : "recordLiveShipment", operationId: crypto.randomUUID(), revision: data.revision,
      args: cancel ? [body.shipmentId, "BILL1", "用户撤销"] : [body.orderId, body.values,
        { provider: body.provider, corpBillid: body.provider === "takesend" ? "TS-TEST" : "BILL1", tracking: body.provider === "takesend" ? "" : "TRACK", customerNumber: "REF" }],
    }, "admin", true);
    if (body.provider === "takesend") customShipment = result.shipmentId;
    await route.fulfill({ json: result });
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { async writeText(value) { window.copied = value; } } });
    window.printCount = 0;
    window.print = () => {
      window.printCount++;
      window.printedCanvas = document.querySelector("#printArea .official-label-page canvas")?.width;
      window.printedPaper = document.querySelector("#printArea .official-label-page")?.className;
    };
  });
  page.setDefaultTimeout(5500);
  page.on("pageerror", (e) => errors.push(e.message));
  const go = (name) => page.locator(`#sidebar [data-page="${name}"]`).click();
  const submit = () => page.locator('#workForm [type="submit"]').click();
  await page.goto(process.env.TEST_URL || "http://127.0.0.1:4190");
  await page.locator("#pdfFiles").waitFor();
  await go("logistics");
  await page.locator('[data-action="logistics-channels"][data-id="jiehang"]').click();
  await page.selectOption("#field-channel", "JH001");
  await submit();
  await page.locator("#workDialog[open]").waitFor({ state: "hidden" });
  for (const [id, provider, name] of [["jiehang", "杰航国际", "杰航"], ["fourpx", "递四方 4PX", "递四方"]]) {
    await go("shipping");
    await page.locator('[data-action="shipping-draft"]').click();
    await page.selectOption("#field-provider", provider);
    await page.selectOption("#field-preset", { index: 1 });
    assert.equal(await page.isVisible("#fourpxOptions"), id === "fourpx");
    assert.equal(await page.isVisible("#jiehangOptions"), id === "jiehang");
    if (id === "fourpx") {
      await page.selectOption("#field-dutyType", "F");
      await page.selectOption("#field-deliveryType", "2");
      await page.selectOption("#field-battery", "N");
    }
    await page.check('#workForm [type="checkbox"]');
    await page.getByRole("button", { name: "向" + name + "申请物流单号" }).click();
    assert.equal(await page.locator('[data-action="proxy-stock-filter"][data-id="库存货|有货"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('[data-action="toggle-proxy-stock"]').count(), 0);
    await page.getByRole("button", { name: "打印" + name + "面单" }).first().waitFor();
    assert.equal(submitted.at(-1).provider, id);
    assert.equal("dutyType" in submitted.at(-1).values, id === "fourpx");
    await go("tracking");
    await page.locator('[data-action="shipment"]').first().click();
    await page.getByRole("button", { name: "从" + name + "刷新追踪号" }).click();
    await page.locator("#workDialog .dialog-body > .detail-grid").getByText("TRACK-UPDATED", { exact: true }).waitFor();
    await page.locator("#workDialog").getByRole("button", { name: "打印" + name + "面单" }).click();
    await page.waitForFunction((n) => window.printCount === n, id === "jiehang" ? 1 : 2);
    await page.locator("#workDialog [data-close]").first().click();
    await go("shipping");
    await page.getByRole("button", { name: "撤销" + name + "并退回" }).click();
    await page.locator('[data-action="shipping-draft"]').waitFor();
  }
  assert.deepEqual(errors, []);
  assert.equal(submitted.length, 6);
  assert.equal(labels, 2);
  await page.locator('[data-action="select"][data-id="ORD-CUSTOM"]').click();
  await page.locator('[data-action="shipping-draft"][data-id="ORD-CUSTOM"]').click();
  const address = page.locator(".shipping-destination");
  assert.match(await address.innerText(), /英国（GB）[\s\S]*Example Buyer[\s\S]*100 Example Street, Unit 2, London, SW1A 1AA/);
  await page.selectOption("#field-provider", "泰嘉物流");
  await page.selectOption("#field-preset", "P-TS-US_E_V");
  assert.equal(await page.isVisible("#destinationWarning"), true);
  await page.selectOption("#field-preset", "P-TS-UK_V");
  assert.equal(await page.isVisible("#destinationWarning"), false);
  await page.fill("#field-fee", "30");
  await address.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-output/draft-address.png" });
  await page.check('#workForm [type="checkbox"]');
  await Promise.all([
    page.waitForResponse((response) => response.status() === 422 && response.url().endsWith("/api/live-shipment")),
    page.getByRole("button", { name: "向泰嘉申请物流单号" }).click(),
  ]);
  const card = page.locator('.proxy-print-order[data-order="ORD-CUSTOM"]');
  const printCustom = async (count, paper, silent = false) => {
    await go("warehouse");
    const task = (await shared.service.read()).data.tasks.find((t) => t.shipmentId === customShipment);
    await page.locator(`[data-action="select"][data-id="${task.id}"]`).click();
    if (paper && silent) await page.locator(".task-detail [data-label-size]").evaluate((select, value) => { select.value = value; }, paper);
    else if (paper) await page.locator(".task-detail [data-label-size]").selectOption(paper);
    await page.locator(".task-detail").getByRole("button", { name: "打印泰嘉面单" }).click();
    await page.waitForFunction((n) => window.printCount === n, count);
    await go("proxyPrint");
  };
  assert.match(await card.innerText(), /非库存货[\s\S]*缺货[\s\S]*Custom wall decor/);
  assert.doesNotMatch(await card.innerText(), /TS-TEST|刷新物流单号|打印拣货单|打开仓库任务/);
  assert.equal(await card.locator(".proxy-stock-reason").count(), 0);
  await page.screenshot({ path: "test-output/live-proxy-print.png" });
  assert.equal(await card.getByRole("button", { name: "打印泰嘉面单" }).count(), 0);
  assert.equal(await page.locator('[data-action="proxy-stock-filter"][data-id="非库存货|缺货"]').getAttribute("aria-pressed"), "true");
  await card.locator('[data-action="toggle-proxy-stock"]').click();
  await page.locator('[data-action="proxy-stock-filter"][data-id="非库存货|有货"]').click();
  await card.getByText("改为缺货").waitFor();
  assert.equal(await card.getByRole("button", { name: "打印泰嘉面单" }).count(), 0);
  await card.locator('[data-action="toggle-proxy-stock"]').click();
  await page.locator('[data-action="proxy-stock-filter"][data-id="非库存货|缺货"]').click();
  await printCustom(3);
  assert.ok(await page.evaluate(() => window.printedCanvas > 1000));
  assert.doesNotMatch(await card.innerText(), /TRACK-UPDATED/);
  assert.doesNotMatch(await card.innerText(), /刷新物流单号|查看详情|打印拣货单|打开仓库任务/);
  await page.getByRole("button", { name: "紧凑列表" }).click();
  assert.equal(await page.locator(".proxy-compact th").count(), 5);
  assert.equal(await page.locator(".proxy-compact .compact-actions").count(), 0);
  await page.locator('.proxy-compact [data-action="toggle-proxy-stock"]').click();
  await page.locator('[data-action="proxy-stock-filter"][data-id="非库存货|有货"]').click();
  await page.getByRole("button", { name: "图文卡片" }).click();
  await page.fill("#workspaceSearch", "track-updated");
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/workspace?since=")),
    card.getByText("刷新物流单号").click(),
  ]);
  assert.equal(await page.locator("#workDialog[open]").count(), 0);
  assert.equal(await card.getByRole("button", { name: "下载面单", exact: true }).count(), 0);
  await card.getByRole("button", { name: "发货", exact: true }).waitFor();
  assert.equal(customQueries, 3);
  await page.getByRole("button", { name: "紧凑列表" }).click();
  const compact = page.locator('.proxy-compact tr[data-order="ORD-CUSTOM"]');
  assert.match(await compact.innerText(), /英国（GB）[\s\S]*TS-TEST[\s\S]*TRACK-UPDATED[\s\S]*有货/);
  await page.screenshot({ path: "test-output/proxy-compact.png" });
  assert.equal(await compact.getByRole("button", { name: "打印泰嘉面单" }).count(), 0);
  await printCustom(4);
  assert.equal(labels, 4, "换号后重新下载，随后打印复用这份面单");
  await printCustom(5);
  assert.equal(labels, 4, "连续重打不再请求物流商");
  assert.match(await page.evaluate(() => window.printedPaper), /official-paper-square/);
  await printCustom(6, "100-100");
  assert.equal(labels, 4, "默认短版可复用已经取得的官方文件");
  assert.match(await page.evaluate(() => window.printedPaper), /official-paper-square/);
  await printCustom(7, "100-150");
  assert.equal(labels, 5, "手动选择长版时单独获取官方文件");
  assert.match(await page.evaluate(() => window.printedPaper), /official-paper-tall/);
  await printCustom(8, "100-100", true);
  assert.match(await page.evaluate(() => window.printedPaper), /official-paper-square/);
  await go("warehouse");
  const templateTask = (await shared.service.read()).data.tasks.find((t) => t.shipmentId === customShipment);
  await page.locator(`[data-action="select"][data-id="${templateTask.id}"]`).click();
  await page.locator(".task-detail").getByRole("button", { name: "查看可用模板" }).click();
  await page.locator('.task-detail [data-label-size] option[value="code:LABEL(100*100)"]').waitFor({ state: "attached" });
  await page.locator(".task-detail [data-label-size]").selectOption("code:LABEL(100*100)");
  await page.locator(".task-detail").getByRole("button", { name: "打印泰嘉面单" }).click();
  await page.waitForFunction(() => window.printCount === 9);
  assert.match(await page.evaluate(() => window.printedPaper), /official-paper-square/);
  assert.equal(labels, 6, "泰嘉实际模板编码单独获取官方文件");
  await go("proxyPrint");
  await page.getByRole("button", { name: "图文卡片" }).click();
  await card.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-output/proxy-live-mobile.png" });
  assert.equal(await card.evaluate((row) => row.scrollWidth <= row.clientWidth), true);
  await page.setViewportSize({ width: 1280, height: 720 });
  assert.equal(submitted.filter((s) => s.provider === "takesend").length, 1);
  await go("orders");
  await page.fill("#workspaceSearch", "TS-TEST");
  const cardShipping = page.locator(".order-card-shipping");
  await cardShipping.getByText("TRACK-UPDATED", { exact: true }).waitFor();
  await cardShipping.getByText("000111GB", { exact: true }).waitFor();
  assert.equal(await cardShipping.locator("[data-label-size], [data-action=print-official]").count(), 0);
  await page.locator('.order-card [data-action="order"]').click();
  await page.locator("#workDialog[open]").waitFor();
  assert.equal(await page.locator("#workDialog [data-label-size], #workDialog [data-action=print-official]").count(), 0);
  await page.locator("#workDialog [data-close]").first().click();
  await cardShipping.getByRole("button", { name: "复制尾程单号" }).click();
  assert.equal(await page.evaluate(() => window.copied), "000111GB");
  assert.equal((await shared.service.read()).data.returns.length, 0);
  await cardShipping.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-output/order-card-last-mile.png" });
  await go("tracking");
  await page.fill("#workspaceSearch", "TS-TEST");
  await page.getByRole("button", { name: "同步物流与费用" }).click();
  await page.locator("tbody").getByText("CNY 28.39", { exact: true }).first().waitFor();
  assert.deepEqual(await page.locator("thead th").allTextContents(), [
    "业务单号 / 顾客", "物流商", "收货渠道", "物流单号 / 尾程", "运费", "其他费用", "费用合计",
    "实重", "材积重", "结算重", "仓库 / 状态", "最新物流信息", "操作",
  ]);
  assert.match(await page.locator("tbody tr").innerText(), /CNY 28.39[\s\S]*CNY 3.20[\s\S]*CNY 31.59[\s\S]*未返回[\s\S]*未返回[\s\S]*0.043 kg/);
  assert.match(await page.locator(".freight-totals").innerText(), /正式单 1 笔.*已获取账单 1 笔.*CNY 28.39/);
  await page.screenshot({ path: "test-output/freight-list.png" });
  await page.locator(".latest-scan summary").click();
  await page.screenshot({ path: "test-output/etsy-tracking-expanded.png", fullPage: true });
  assert.match(await page.locator(".latest-scan").innerText(), /London[\s\S]*28.39[\s\S]*其他费用 3.20[\s\S]*31.59/);
  await page.fill("#workspaceSearch", "LOCAL-GB-1234");
  assert.match(await page.locator("tbody").innerText(), /TRACK-UPDATED[\s\S]*LOCAL-GB-1234[\s\S]*28.39[\s\S]*预计 CNY 30[\s\S]*已交当地派送/);
  const [freight] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "导出运费核算表" }).click(),
  ]);
  const { readFile } = await import("node:fs/promises");
  const csv = await readFile(await freight.path(), "utf8");
  assert.match(csv, /TS-TEST.*TRACK-UPDATED.*LOCAL-GB-1234.*"30","CNY","28.39","3.20","31.59","0.043".*其他费用 3.20/);
  assert.doesNotMatch(csv, /BILL1|Example Buyer|Example Street/);
  await page.locator('[data-action="shipment"]').click();
  const info = page.locator("#workDialog .carrier-reconciliation");
  assert.match(await info.innerText(), /LOCAL-GB-1234[\s\S]*运费 28.39 · 其他费用 3.20[\s\S]*31.59[\s\S]*已交当地派送/);
  await page.locator("#workDialog").getByRole("button", { name: "同步物流与费用" }).click();
  await info.waitFor();
  await info.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-output/carrier-sync.png" });
  await page.locator("#workDialog [data-close]").first().click();
  await go("proxyPrint");
  await page.fill("#workspaceSearch", "LOCAL-GB-1234");
  await card.getByText("LOCAL-GB-1234", { exact: true }).waitFor();
  await page.screenshot({ path: "test-output/carrier-numbers.png" });
  await card.getByRole("button", { name: "发货", exact: true }).click();
  assert.match(await page.locator("#workDialog").innerText(), /CUSTOM-01.*已发货|CUSTOM-01[\s\S]*已交给物流商/);
  await page.locator('#workForm input[name="confirmed"]').check();
  await page.getByRole("button", { name: "确认发货", exact: true }).click();
  await card.getByText("已发货", { exact: true }).waitFor();
  assert.equal(await card.getByRole("button", { name: "发货", exact: true }).count(), 0);
  const afterDispatch = (await shared.service.read()).data;
  assert.equal(afterDispatch.tasks.find((t) => t.shipmentId === customShipment).status, "已交运");
  assert.equal(afterDispatch.returns.filter((r) => r.shipmentId === customShipment).length, 1);
  await page.screenshot({ path: "test-output/dispatch-order.png" });
  await go("returns");
  const billedDate = afterDispatch.shipments.find((shipment) => shipment.id === customShipment).createdAt;
  await page.fill("#freightStoreName", "Test");
  assert.equal(await page.locator(".freight-settlement-table tbody tr").count(), 0, "店铺名不会模糊合并");
  await page.fill("#freightStoreName", "Test Shop");
  await page.fill("#freightPeriodValue", billedDate.slice(0, 7));
  assert.match(await page.locator(".freight-settlement-summary").innerText(), /CNY 31\.59/);
  assert.match(await page.locator(`.freight-settlement-table tr[data-freight-shipment="${customShipment}"]`).innerText(), /28\.39[\s\S]*3\.20[\s\S]*31\.59/);
  await page.screenshot({ path: "test-output/store-freight-settlement.png" });
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: "test-output/store-freight-mobile.png" });
  await page.setViewportSize({ width: 1280, height: 720 });
  const [storeFreight] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "导出本期对账 CSV" }).click(),
  ]);
  assert.match(await readFile(await storeFreight.path(), "utf8"), /Test Shop[\s\S]*"28\.39","3\.20","31\.59"/);
  await page.selectOption("#freightPeriodMode", "week");
  await page.fill("#freightPeriodValue", currentFreightPeriod("week", new Date(billedDate)));
  assert.match(await page.locator(".freight-settlement-summary").innerText(), /CNY 31\.59/);
  const profitRow = page.locator('[data-profit-order="ORD-CUSTOM"]');
  await profitRow.getByText("¥59.85", { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector("#workDialog[open]"));
  await page.locator(".profit-rate").getByText(/2026-12-16/).waitFor();
  assert.equal(await page.locator(".profit-table tbody tr").count(), 2);
  assert.match(await profitRow.innerText(), /USD 12[\s\S]*¥12.77[\s\S]*¥7.18[\s\S]*¥59.85[\s\S]*¥28.39[\s\S]*待补成本/);
  await page.fill("#workspaceSearch", "Sam Walker");
  assert.equal(await page.locator(".profit-table tbody tr").count(), 1);
  await profitRow.getByText("填写成本").click();
  await page.fill("#field-cost", "21.10");
  assert.match(await page.locator("#profitPreview").innerText(), /利润 ¥10.36/);
  await page.screenshot({ path: "test-output/profit-edit.png" });
  await submit();
  await profitRow.getByText("¥10.36", { exact: true }).waitFor();
  const inputs = (await shared.service.read()).data.orders.find((o) => o.id === "ORD-CUSTOM").profitInputs;
  assert.equal(inputs.cost, "21.10");
  assert.equal(inputs.platformFeeRate, "16");
  assert.equal(inputs.adFeeRate, "9");
  assert.deepEqual(inputs.rates, {}, "只填成本不应锁定当天参考汇率");
  await page.fill("#workspaceSearch", "");
  usdRate = "6.50000000";
  await page.getByRole("button", { name: "更新汇率" }).click();
  await page.locator('[data-profit-order="ORD-BROWSER"]').getByText("¥55.58", { exact: true }).waitFor();
  assert.match(await profitRow.innerText(), /¥6.09/);
  await page.screenshot({ path: "test-output/profit-orders.png", fullPage: true });
  await page.getByRole("button", { name: "人工回填记录" }).click();
  await page.locator(".return-tracking").getByText("001234567890GB").waitFor();
  assert.match(await page.locator("tbody").innerText(), /Sam Walker[\s\S]*Example Buyer[\s\S]*TS-WAY-02/);
  await page.fill("#workspaceSearch", "unknown address");
  assert.equal(await page.locator("tbody tr").count(), 0);
  for (const term of ["CUSTOM-01", "example street unit 2 london", "example buyer", "Sam Walker"]) {
    await page.fill("#workspaceSearch", term);
    assert.equal(await page.locator("tbody tr").count(), 1);
  }
  await page.getByRole("button", { name: "复制资料" }).click();
  assert.equal(await page.evaluate(() => window.copied), "001234567890GB");
  assert.equal((await shared.service.read()).data.returns[0].status, "待回填");
  await page.screenshot({ path: "test-output/etsy-return-numbers.png" });
  await go("tracking");
  await page.fill("#workspaceSearch", "Sam Walker");
  assert.match(await page.locator("tbody").innerText(), /TS-TEST[\s\S]*TS-WAY-02[\s\S]*001234567890GB/);
  assert.equal(submitted.filter((body) => body.action === "syncReturnNumbers").length, 2);
  await go("returns");
  await profitRow.getByText("¥6.09", { exact: true }).waitFor();
  await page.getByRole("button", { name: "人工回填记录" }).click();
  await page.getByRole("button", { name: "确认已人工填写" }).click();
  assert.match(await page.locator("#workDialog").innerText(), /001234567890GB/);
  await submit();
  await page.locator("tbody").getByText("已回填", { exact: true }).waitFor();
  await go("orders");
  await cardShipping.getByText("001234567890GB", { exact: true }).waitFor();
  assert.equal(submitted.filter((body) => body.action === "syncReturnNumbers").length, 2);
  assert.deepEqual(errors, []);
  console.log("缺货操作隐藏、有货发货、仓库打印、轨迹运费、尾程自动同步、搜索、成本与利润核算、汇率锁定和人工复制回填通过");
} finally { await browser.close(); }
