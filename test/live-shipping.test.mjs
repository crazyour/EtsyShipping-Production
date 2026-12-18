import test from "node:test";
import assert from "node:assert/strict";
import { sharedFixture, exampleOrder } from "./shared-fixture.mjs";
import { emptyWorkspace } from "../dist/workspace-sharing.js";
import { workspacePrefix } from "../lib/shared-workspace.mjs";
import { createLogisticsConfigService } from "../lib/logistics-config.mjs";
import { createLiveShippingService, RELEASE_SUBMISSION } from "../lib/live-shipping.mjs";
import { prepareTakesendOrder, parseTakesendCreated, parseTakesendDeleted, parseTakesendLabel, parseTakesendTracking,
  takesendCustomerNumber, takesendOrderReference } from "../lib/takesend-webcorder.mjs";

function fixture(fetcher) {
  const base = sharedFixture();
  const run = async ([command, ...args] = []) => {
    if (command === "EVAL" && args[0] === RELEASE_SUBMISSION) {
      if (base.values.get(args[2]) === args[3]) base.values.delete(args[2]);
      return 1;
    }
    if (command === "SET") {
      if (args[2] === "NX" && base.values.has(args[0])) return null;
      base.values.set(args[0], args[1]);
      return "OK";
    }
    if (command === "DEL") { base.values.delete(args[0]); return 1; }
    return base.run([command, ...args]);
  };
  const data = emptyWorkspace();
  data.orders.push({ ...exampleOrder, id: "ORD-LIVE", number: "ZY-LIVE-1", status: "待选物流",
    craftCategory: "未分类", sku: "BM-01", phone: "15551234567", state: "WA" });
  data.warehouses[1] = { ...data.warehouses[1], sender: "Sender", address: "1 Shipping Road",
    phone: "123456789", postal: "200000" };
  data.presets.push({ id: "P-LIVE", name: "美国专线", provider: "其他", providerName: "泰嘉物流",
    channel: "USEX6", enabled: true });
  data.customsCategories.push({ id: "C-LIVE", name: "书签", englishName: "Brass bookmark",
    hsCode: "830629", material: "Brass", usage: "Decoration", value: 12, currency: "USD", enabled: true });
  base.values.set(`${workspacePrefix()}:data`, JSON.stringify(data));
  const shipmentValues = { preset: "P-LIVE", warehouse: "上海仓", weight: 100, customsCategoryId: "C-LIVE" };
  return { ...base, run, data, shipmentValues, serviceWorkspace: base.service, service: createLiveShippingService(run, fetcher) };
}

test("泰嘉请求包含已有收发件、渠道和申报资料，不拦截仓库国家或地址格式", () => {
  const f = fixture();
  const body = prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" }).body;
  assert.match(body, /^<\?xml[^>]+><CreateAndPreAlertOrderService>/);
  assert.match(body, /<CreateAndPreAlertOrderRequestArray><CreateAndPreAlertOrderRequest>/);
  assert.doesNotMatch(body, /<CreateOrderServiceRequestArray>/);
  assert.match(body, /<channelid>USEX6<\/channelid>/);
  assert.match(body, /<rectel>15551234567<\/rectel>/);
  assert.match(body, /<sendercountry>CN<\/sendercountry>/);
  assert.match(body, /<itemsbprice>12\.00<\/itemsbprice>/);
  assert.match(body, /<weight>0\.100<\/weight>/);
  f.data.warehouses[1].country = "中国";
  assert.match(prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" }).body, /<sendercountry>中国<\/sendercountry>/);
  f.data.warehouses[1].address = "演练地址";
  assert.match(prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" }).body, /<senderaddr>演练地址<\/senderaddr>/);
});

test("只有泰嘉明确成功并返回公司单号才确认正式下单", () => {
  assert.deepEqual(parseTakesendCreated("<CreateOrderService><CreateOrderServiceResponseArray><CreateOrderServiceResponse><Ack>执行成功</Ack><OrderItem><billid>TR1</billid><corpbillid>CORP1</corpbillid></OrderItem></CreateOrderServiceResponse></CreateOrderServiceResponseArray></CreateOrderService>", "A"),
    { corpBillid: "CORP1", tracking: "TR1", customerNumber: "A" });
  assert.throws(() => parseTakesendCreated("<CreateOrderService><Ack>执行失败</Ack><Error>渠道错误</Error></CreateOrderService>", "A"), /未确认/);
  assert.throws(() => parseTakesendCreated('{"statusCode":"success","returnDatas":[]}', "A"), /未确认/);
  const duplicate = "<CreateOrderService><CreateOrderServiceResponseArray><CreateOrderServiceResponse><Ack>执行失败</Ack><Error>重复的客户订单号有【ETSY-4245891506,】。</Error></CreateOrderServiceResponse></CreateOrderServiceResponseArray></CreateOrderService>";
  assert.throws(() => parseTakesendCreated(duplicate, "ETSY-4245891506"), (error) =>
    error.status === 409 && /先在泰嘉后台按该号核对/.test(error.message));
});

test("泰嘉 XML 转义用户输入，按文档解析面单与追踪号", () => {
  const f = fixture();
  f.data.orders[0].recipient = "A & B <Buyer>";
  const body = prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" }).body;
  assert.match(body, /<recname>A &amp; B &lt;Buyer&gt;<\/recname>/);
  assert.deepEqual(parseTakesendLabel("<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/A&amp;B.pdf</printurl></printlabel>"),
    { url: "http://k5.takesend.com:8180/printPdf/A&B.pdf", missing: "" });
  assert.equal(parseTakesendTracking("<GetOrderBillid><Ack>true</Ack><ReBillidArr><corpbillid>OTHER</corpbillid><billid>X</billid></ReBillidArr><ReBillidArr><corpbillid>CORP1</corpbillid><billid>TRACK</billid></ReBillidArr></GetOrderBillid>", "CORP1"), "TRACK");
});

test("泰嘉客户订单号去除 Etsy 的井号，其他不支持字符生成稳定且合法的引用号", () => {
  assert.equal(takesendCustomerNumber("ETSY-#4257125066"), "ETSY-4257125066");
  assert.equal(takesendCustomerNumber("ETSY-4257125066"), "ETSY-4257125066");
  const other = takesendCustomerNumber("店铺#订单/42");
  assert.match(other, /^[A-Za-z0-9_ -]{1,50}$/);
  assert.equal(other, takesendCustomerNumber("店铺#订单/42"));
  assert.notEqual(other, takesendCustomerNumber("店铺#订单/43"));
  const f = fixture();
  f.data.orders[0].number = "ETSY-#4257125066";
  const prepared = prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" });
  assert.match(prepared.body, /<refernumb>ETSY-4257125066<\/refernumb>/);
  assert.equal(prepared.customerNumber, "ETSY-4257125066");
  assert.equal(f.data.orders[0].number, "ETSY-#4257125066");
});

test("撤销后重新下单和同号订单使用不同的泰嘉客户订单号", () => {
  const f = fixture();
  f.data.orders[0].number = "ETSY-#4257125066";
  const original = prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" }).customerNumber;
  assert.equal(original, "ETSY-4257125066");
  f.data.shipments.push({ id: "SHP-CANCELLED", orderId: "ORD-LIVE", status: "已取消",
    live: { provider: "takesend", corpBillid: "TS2612153024719", customerNumber: original } });
  const retried = prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" });
  assert.match(retried.customerNumber, /^ETSY-4257125066-[A-F0-9]{6}-R2$/);
  assert.match(retried.body, new RegExp(`<refernumb>${retried.customerNumber}</refernumb>`));
  assert.equal(takesendOrderReference(f.data, f.data.orders[0]), retried.customerNumber);
  assert.notEqual(retried.customerNumber, original);
  const duplicate = { ...f.data.orders[0], id: "ORD-OTHER" };
  f.data.orders.push(duplicate);
  const other = takesendOrderReference(f.data, duplicate);
  assert.match(other, /^ETSY-4257125066-[A-F0-9]{6}$/);
  assert.notEqual(other, retried.customerNumber);
  assert.ok(other.length <= 50);
});

test("正式下单发送一次并回写真实单号", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  try {
    let calls = 0;
    let carrierRaw;
    const f = fixture(async (url, options) => {
      calls++;
      assert.equal(url, "http://k5.takesend.com:8180/WebCOrder?action=addDJCCorder");
      assert.match(options.headers["Content-Type"], /^application\/x-www-form-urlencoded/);
      const request = new URLSearchParams(options.body).get("xml");
      assert.match(request, /<clientid>CID<\/clientid>/);
      assert.match(request, /<authtoken>TOKEN<\/authtoken>/);
      assert.match(request, /<refernumb>ZY-LIVE-1<\/refernumb>/);
      assert.match(request, /<channelid>USEX6<\/channelid>/);
      carrierRaw = "<CreateOrderService><CreateOrderServiceResponseArray><CreateOrderServiceResponse><Ack>执行成功</Ack><OrderItem><billid>TR1</billid><corpbillid>CORP1</corpbillid></OrderItem></CreateOrderServiceResponse></CreateOrderServiceResponseArray></CreateOrderService>";
      return new Response(carrierRaw, { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    const first = await f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin");
    assert.equal(calls, 1);
    assert.equal(first.carrierResponse, carrierRaw);
    const saved = JSON.parse(f.values.get(`${workspacePrefix()}:data`));
    assert.equal(saved.shipments[0].tracking, "TR1");
    assert.equal(saved.shipments[0].live.corpBillid, "CORP1");
    assert.equal(saved.inventory.find((row) => row.sku === "BM-01").quantity, 99);
    assert.equal(saved.orders[0].proxyPrintStatus, "有货");
    assert.equal(saved.orders[0].proxyPrintType, "库存货");
    assert.equal(saved.shipments[0].events[0].text, "已向泰嘉正式提交订单");
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("缺少 SKU、报关品类和仓库资料时仍请求泰嘉并记录其成功响应", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 10).toString("base64");
  try {
    let calls = 0;
    const f = fixture(async (_url, options) => {
      calls++;
      const request = new URLSearchParams(options.body).get("xml");
      assert.doesNotMatch(request, /<itemsku>/);
      assert.match(request, /<itemsbprice><\/itemsbprice>/);
      assert.doesNotMatch(request, /<sendername>/);
      assert.doesNotMatch(request, /<weight>/);
      return new Response("<CreateOrderService><CreateOrderServiceResponseArray><CreateOrderServiceResponse><Ack>执行成功</Ack><OrderItem><corpbillid>CORP-NO-SKU</corpbillid></OrderItem></CreateOrderServiceResponse></CreateOrderServiceResponseArray></CreateOrderService>", { status: 200 });
    });
    f.data.orders[0].items = [{ title: "未建档商品", sku: "", quantity: 1 }];
    f.data.orders[0].sku = "";
    f.data.customsCategories = [];
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    const result = await f.service.create({ orderId: "ORD-LIVE", values: { preset: "P-LIVE", warehouse: "", weight: "", customsCategoryId: "", fee: "-5" } }, "admin");
    assert.equal(calls, 1);
    assert.equal(result.corpBillid, "CORP-NO-SKU");
    const saved = JSON.parse(f.values.get(`${workspacePrefix()}:data`));
    assert.equal(saved.orders[0].stockStatus, "缺货");
    assert.equal(saved.orders[0].proxyPrintType, "非库存货");
    assert.equal(saved.orders[0].proxyPrintStatus, "缺货");
    assert.equal(saved.orders[0].proxyPrintShortages, undefined);
    assert.equal(saved.orders[0].inventoryReservation, undefined);
    assert.deepEqual(saved.inventory, f.data.inventory);
    assert.equal(saved.shipments[0].tracking, "");
    assert.equal(saved.shipments[0].customsDeclaration, undefined);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉超时后再次点击会重新请求，旧锁记录不阻拦", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64");
  try {
    let calls = 0;
    const f = fixture(async () => { calls++; throw new Error("timeout"); });
    f.values.set(`${workspacePrefix()}:live:takesend:ORD-LIVE`, JSON.stringify({ state: "unknown" }));
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), /结果未知/);
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), /结果未知/);
    assert.equal(calls, 2);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉接口 HTTP 错误保留完整原始返回且再次点击重新请求", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  try {
    let calls = 0;
    const carrierRaw = '<Error>产品渠道未开通</Error>';
    const f = fixture(async () => {
      calls++;
      return new Response(carrierRaw, { status: 400 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), (error) => {
      assert.match(error.message, /泰嘉接口 HTTP 400/);
      assert.equal(error.carrierResponse, carrierRaw);
      return true;
    });
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), (error) => {
      assert.equal(error.carrierResponse, carrierRaw);
      return true;
    });
    assert.equal(calls, 2);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉业务错误保留完整原始返回", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString("base64");
  try {
    const carrierRaw = '<CreateOrderService><CreateOrderServiceResponseArray><CreateOrderServiceResponse><Ack>执行失败</Ack><Error>渠道错误</Error></CreateOrderServiceResponse></CreateOrderServiceResponseArray></CreateOrderService>';
    const f = fixture(async () => new Response(carrierRaw, { status: 200 }));
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), (error) => {
      assert.equal(error.carrierResponse, carrierRaw);
      return true;
    });
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("官方面单经服务端下载，且只能取泰嘉可信域名的 PDF", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  try {
    const requests = [];
    const f = fixture(async (url, options) => {
      requests.push(String(url));
      if (String(url).includes("action=getOrderPrintLabel")) {
        const xml = new URLSearchParams(options.body).get("xml");
        assert.match(xml, /<corpbillid>CORP1<\/corpbillid>/);
        assert.match(xml, /<paper>100-100<\/paper>/);
        assert.match(xml, /<content>1<\/content>/);
        return new Response("<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/CORP1.pdf</printurl></printlabel>", { status: 200 });
      }
      return new Response("%PDF-1.4\nfixture", { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-LIVE", orderId: "ORD-LIVE", events: [], weight: 100, fee: 0,
      labelSettings: { paper: "100×150mm" }, live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    const label = await f.service.label("SHP-LIVE");
    assert.equal(label.type, "application/pdf");
    assert.deepEqual(requests, [
      "http://k5.takesend.com:8180/WebCOrder?action=getOrderPrintLabel",
      "http://k5.takesend.com:8180/printPdf/CORP1.pdf",
    ]);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉文档及实际返回的双斜杠面单地址可下载，非泰嘉域名保留原始返回", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 17).toString("base64");
  try {
    let raw = "<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8888//printPdf/CORP1.pdf</printurl></printlabel>";
    const downloaded = [];
    const f = fixture(async (url) => {
      if (String(url).includes("action=getOrderPrintLabel")) return new Response(raw);
      downloaded.push(String(url));
      return new Response("%PDF-1.4\nfixture");
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-URL", orderId: "ORD-LIVE", events: [], weight: 100, fee: 0,
      live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    assert.equal((await f.service.label("SHP-URL")).type, "application/pdf");
    assert.deepEqual(downloaded, ["http://k5.takesend.com:8888/printPdf/CORP1.pdf"]);
    raw = "<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180//upload/printPdf/20261215714584340400.pdf</printurl><notcorpbillid></notcorpbillid></printlabel>";
    assert.equal((await f.service.label("SHP-URL")).type, "application/pdf");
    assert.equal(downloaded[1], "http://k5.takesend.com:8180/upload/printPdf/20261215714584340400.pdf");
    raw = "<printlabel><Ack>true</Ack><printurl>http://example.com/printPdf/CORP1.pdf</printurl></printlabel>";
    await assert.rejects(f.service.label("SHP-URL"), (error) => {
      assert.equal(error.carrierResponse, raw);
      return true;
    });
    assert.equal(downloaded.length, 2);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉未给面单地址时保留取面单接口原始返回", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  try {
    const raw = "<printlabel><Ack>false</Ack><Error>订单尚未确认</Error></printlabel>";
    const f = fixture(async (url) => {
      assert.match(String(url), /action=getOrderPrintLabel$/);
      return new Response(raw, { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-LIVE", orderId: "ORD-LIVE", events: [], weight: 100, fee: 0,
      live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    await assert.rejects(f.service.label("SHP-LIVE"), (error) => {
      assert.equal(error.carrierResponse, raw);
      return true;
    });
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉 EU_V 优先按名称选择 E邮宝长，覆盖旧短版设置", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 14).toString("base64");
  try {
    const requests = [];
    const f = fixture(async (url, options) => {
      requests.push(String(url));
      if (String(url).includes("action=getPageLabelByChannelCode")) {
        assert.deepEqual(JSON.parse(new URLSearchParams(options.body).get("xml")),
          { token: "TOKEN", clientid: "CID", channelCode: "EU_V" });
        return new Response(JSON.stringify({ StatusCode: true, pagerList: [
          { pagerCode: "100-100", pagerName: "label(100*100)" },
          { pagerCode: "EUB_LONG", pagerName: "E邮宝长" },
          { pagerCode: "100-150", pagerName: "标签(100*150)" },
        ] }), { status: 200 });
      }
      if (String(url).includes("action=getOrderPrintLabel")) {
        assert.match(new URLSearchParams(options.body).get("xml"), /<paper>EUB_LONG<\/paper>/);
        return new Response("<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/EU_V.pdf</printurl></printlabel>", { status: 200 });
      }
      return new Response("%PDF-1.4\nfixture", { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-EU", orderId: "ORD-LIVE", events: [], status: "待交运", weight: 100, fee: 0,
      channel: "EU_V", labelSettings: { paper: "100×100mm" },
      live: { provider: "takesend", corpBillid: "TS2612153054807" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    const label = await f.service.label("SHP-EU", "100-150");
    assert.equal(label.type, "application/pdf");
    assert.equal(requests.filter((url) => url.includes("action=getPageLabelByChannelCode")).length, 1);
    assert.equal(requests.filter((url) => url.includes("action=getOrderPrintLabel")).length, 1);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉按所选渠道返回的纸张编码打印面单", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 16).toString("base64");
  try {
    for (const channel of ["USEX6", "USEX18", "US_E_V", "US_PCN18", "EU_V", "USAIRDHL6", "USAIRDHL5", "UK_V", "SGEMS"]) {
      const f = fixture(async (url, options) => {
        if (String(url).includes("action=getPageLabelByChannelCode")) {
          assert.equal(JSON.parse(new URLSearchParams(options.body).get("xml")).channelCode, channel);
          return new Response(JSON.stringify({ StatusCode: true, pagerList: [
            { pagerCode: "A4-6-3", pagerName: "A4 (3 orders)" },
            { pagerCode: `LONG-${channel}`, pagerName: "E邮宝长" },
          ] }), { status: 200 });
        }
        if (String(url).includes("action=getOrderPrintLabel")) {
          assert.ok(new URLSearchParams(options.body).get("xml").includes(`<paper>LONG-${channel}</paper>`));
          return new Response("<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/OK.pdf</printurl></printlabel>");
        }
        return new Response("%PDF-1.4\nfixture");
      });
      await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
      f.data.shipments.push({ id: `SHP-${channel}`, orderId: "ORD-LIVE", events: [], status: "待交运", weight: 100, fee: 0,
        channel, labelSettings: { paper: "100×150mm" }, live: { provider: "takesend", corpBillid: "CORP1" } });
      f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
      assert.equal((await f.service.label(`SHP-${channel}`, "100-150")).type, "application/pdf");
    }
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉通用 LABEL 尺寸可打印，模板列表缺失时仍尝试正式取面单", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 19).toString("base64");
  try {
    const requested = [];
    let papers = [
      { pagerCode: "LABEL(100*100)", pagerName: "标签纸" },
      { pagerCode: "LONG_150", pagerName: "LABEL(100*150)" },
    ];
    const f = fixture(async (url, options) => {
      if (String(url).includes("getPageLabelByChannelCode"))
        return Response.json({ StatusCode: true, pagerList: papers });
      if (String(url).includes("getOrderPrintLabel")) {
        requested.push(/<paper>([^<]+)<\/paper>/.exec(new URLSearchParams(options.body).get("xml"))[1]);
        return new Response('<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/test.pdf</printurl></printlabel>');
      }
      return new Response("%PDF-1.4\nfixture");
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-GENERIC", orderId: "ORD-LIVE", events: [], status: "待交运", weight: 100, fee: 0,
      channel: "GENERIC", labelSettings: { paper: "100×100mm" }, live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    assert.deepEqual((await f.service.paperOptions("SHP-GENERIC")).papers, [
      { code: "LABEL(100*100)", name: "标签纸" }, { code: "LONG_150", name: "LABEL(100*150)" },
    ]);
    await f.service.label("SHP-GENERIC", "100-100");
    await f.service.label("SHP-GENERIC", "100-150");
    await f.service.label("SHP-GENERIC", "code:LABEL(100*100)");
    assert.deepEqual(requested, ["LABEL(100*100)", "LONG_150", "LABEL(100*100)"]);
    papers = [{ pagerCode: "A4", pagerName: "A4 纸" }];
    f.data.shipments.at(-1).channel = "ONLY-A4";
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    await f.service.label("SHP-GENERIC", "100-100");
    assert.equal(requested.at(-1), "100-100", "渠道模板列表不全时仍调用泰嘉正式打印接口");
    papers = [];
    f.data.shipments.at(-1).channel = "NO-LIST";
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    await f.service.label("SHP-GENERIC", "100-100");
    assert.equal(requested.at(-1), "100-100", "列表接口报错时仍可向正式打印接口请求面单");
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉拒绝长版时保留原始返回，不自动改选短版", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 15).toString("base64");
  try {
    const papers = [];
    const rejection = "<printlabel><Ack>false</Ack><Errror>打印标签异常：只支持【LABEL(100*100),A4】纸张</Errror></printlabel>";
    const f = fixture(async (url, options) => {
      if (String(url).includes("getPageLabelByChannelCode"))
        return Response.json({ StatusCode: true, pagerList: [{ pagerCode: "100-150", pagerName: "E邮宝长" }] });
      if (String(url).includes("action=getOrderPrintLabel")) {
        const paper = /<paper>([^<]+)<\/paper>/.exec(new URLSearchParams(options.body).get("xml"))?.[1];
        papers.push(paper);
        return new Response(rejection);
      }
      return new Response("%PDF-1.4\nfixture", { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-PAPER", orderId: "ORD-LIVE", events: [], status: "待交运", weight: 100, fee: 0,
      channel: "USEX6", labelSettings: { paper: "100×150mm" },
      live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    await assert.rejects(f.service.label("SHP-PAPER", "100-150"), (error) => error.carrierResponse === rejection);
    assert.deepEqual(papers, ["100-150"]);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉追踪号稍后生成时可安全刷新并回写", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 10).toString("base64");
  try {
    const f = fixture(async (url, options) => {
      assert.match(String(url), /action=getBillidByCorpBillid$/);
      assert.match(new URLSearchParams(options.body).get("xml"), /<GetBillidArray><corpbillid>CORP1<\/corpbillid><\/GetBillidArray>/);
      return new Response("<GetOrderBillid><Ack>true</Ack><ReBillidArr><corpbillid>CORP1</corpbillid><billid>TRACK-LATER</billid></ReBillidArr></GetOrderBillid>", { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-LIVE", orderId: "ORD-LIVE", events: [], weight: 100, fee: 0,
      warehouse: "上海仓", tracking: "", live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    const result = await f.service.refreshTracking("SHP-LIVE", "admin");
    assert.equal(result.tracking, "TRACK-LATER");
    assert.equal(JSON.parse(f.values.get(`${workspacePrefix()}:data`)).shipments[0].tracking, "TRACK-LATER");
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉明确删除公司单号后才退回订单并恢复库存", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 12).toString("base64");
  try {
    const raw = "<DelectOrderBillid><Ack>true</Ack><DelectTrue><corpBillid>CORP1</corpBillid></DelectTrue><DelectFalse></DelectFalse></DelectOrderBillid>";
    let calls = 0;
    const f = fixture(async (url, options) => {
      calls++;
      assert.equal(url, "http://k5.takesend.com:8180/WebCOrder?action=delectCorpBillid");
      const xml = new URLSearchParams(options.body).get("xml");
      assert.match(xml, /<DelectOrderBillid>/);
      assert.match(xml, /<CorpBillidArray><corpbillid>CORP1<\/corpbillid><\/CorpBillidArray>/);
      return new Response(raw, { status: 200 });
    });
    f.data.orders[0].status = "仓库处理中";
    f.data.orders[0].proxyPrintShipmentId = "SHP-LIVE";
    f.data.orders[0].proxyPrintStatus = "有货";
    f.data.orders[0].proxyPrintType = "库存货";
    f.data.orders[0].inventoryReservation = { shipmentId: "SHP-LIVE", items: [{ sku: "BM-01", quantity: 1 }] };
    f.data.inventory.find((row) => row.sku === "BM-01").quantity = 3;
    f.data.shipments.push({ id: "SHP-LIVE", orderId: "ORD-LIVE", status: "待交运", events: [], weight: 100, fee: 0,
      warehouse: "上海仓", live: { provider: "takesend", corpBillid: "CORP1" } });
    f.data.tasks.push({ id: "TASK-LIVE", orderId: "ORD-LIVE", shipmentId: "SHP-LIVE", status: "待领取", weight: 0 });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    assert.deepEqual(parseTakesendDeleted(raw, "CORP1"), { corpBillid: "CORP1" });
    const result = await f.service.cancel("SHP-LIVE", "admin");
    assert.equal(result.orderId, "ORD-LIVE");
    assert.equal(result.carrierResponse, raw);
    assert.equal(calls, 1);
    const saved = JSON.parse(f.values.get(`${workspacePrefix()}:data`));
    assert.equal(saved.orders[0].status, "待选物流");
    assert.equal(saved.orders[0].inventoryReservation, undefined);
    assert.equal(saved.orders[0].proxyPrintStatus, undefined);
    assert.equal(saved.inventory.find((row) => row.sku === "BM-01").quantity, 4);
    assert.equal(saved.shipments.find((row) => row.id === "SHP-LIVE").status, "已取消");
    assert.equal(saved.tasks.find((row) => row.id === "TASK-LIVE").status, "已取消");
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉未确认删除时不退回真实订单", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 13).toString("base64");
  try {
    const raw = "<DelectOrderBillid><Ack>true</Ack><DelectTrue></DelectTrue><DelectFalse><corpBillid>CORP1</corpBillid><errorMsg>状态不是已预报</errorMsg></DelectFalse></DelectOrderBillid>";
    const f = fixture(async () => new Response(raw, { status: 200 }));
    f.data.orders[0].status = "仓库处理中";
    f.data.shipments.push({ id: "SHP-LIVE", orderId: "ORD-LIVE", status: "待交运", events: [], weight: 100, fee: 0,
      live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    await assert.rejects(f.service.cancel("SHP-LIVE", "admin"), (error) => {
      assert.equal(error.carrierResponse, raw);
      return true;
    });
    const saved = JSON.parse(f.values.get(`${workspacePrefix()}:data`));
    assert.equal(saved.orders[0].status, "仓库处理中");
    assert.equal(saved.shipments.find((row) => row.id === "SHP-LIVE").status, "待交运");
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

async function carrierFixture(t, provider, respond) {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 27).toString("base64");
  t.after(() => {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  });
  const calls = [];
  const f = fixture(async (url, options) => {
    const target = new URL(url);
    const call = { target, method: target.searchParams.get("method"), options, payload: options.body && JSON.parse(options.body) };
    calls.push(call);
    const result = await respond(call);
    return result instanceof Response ? result : Response.json(result);
  });
  const credentials = provider === "fourpx" ? { appKey: "APP-KEY", appSecret: "APP-SECRET", accessToken: "oauth+a/b" }
    : { clientId: "CUSTOMER-ID", token: "JH-SECRET" };
  await createLogisticsConfigService(f.run).save(provider, credentials, "admin");
  const preset = f.data.presets.find((p) => p.id === f.shipmentValues.preset);
  preset.providerName = provider === "fourpx" ? "递四方 4PX" : "杰航国际";
  preset.channel = provider === "fourpx" ? "QC" : "JH001";
  f.data.orders[0].quantity = 2;
  f.data.orders[0].items = [{ sku: "BM-01", quantity: 2, title: "Brass bookmark" }];
  f.values.set(workspacePrefix() + ":data", JSON.stringify(f.data));
  const values = { ...f.shipmentValues, weight: 200, vatTaxId: "IM1234567890", ...(provider === "fourpx" ? {
    dutyType: "F", deliveryType: "2", domesticReturn: "U", overseasReturn: "Y", battery: "N" } : {}) };
  return { ...f, calls, body: { orderId: "ORD-LIVE", provider, values },
    snapshot: () => JSON.parse(f.values.get(workspacePrefix() + ":data")) };
}

test("递四方按 1.1.0 签名提交，查询换号、打印并撤销，重下生成新参考号", async (t) => {
  const { createHash } = await import("node:crypto");
  let ref, cancelled = false;
  const f = await carrierFixture(t, "fourpx", ({ method, payload }) => {
    switch (method) {
      case "ds.xms.logistics_product.getlist": return { result: "1", data: [{ logistics_product_code: "QC", logistics_product_name_cn: "普货" }] };
      case "ds.xms.order.create":
        ref = payload.ref_no;
        return { result: "1", data: { ds_consignment_no: cancelled ? "DS002" : "DS001", ref_no: ref, "4px_tracking_no": "4PX001" } };
      case "ds.xms.order.get": return { result: "1", data: [{ consignment_info: { ds_consignment_no: "DS001", ref_no: ref, logistics_channel_no: "FINAL01" } }] };
      case "ds.xms.label.get": return { result: "1", data: { label_url_info: { logistics_label: "http://fpx-xms-oss.oss-cn-shenzhen.aliyuncs.com/order.pdf" } } };
      case "ds.xms.order.cancel": cancelled = true; return { result: "1", errors: null, data: null };
      default: return new Response("%PDF-1.4\nfixture");
    }
  });
  assert.deepEqual(await f.service.channels("fourpx"), { channels: [{ code: "QC", name: "普货" }] });
  const { shipmentId } = await f.service.create(f.body, "admin");
  const original = ref;
  const { target, payload, options } = f.calls[1];
  assert.equal(target.origin + target.pathname, "https://open.4px.com/router/api/service");
  const params = target.searchParams;
  assert.equal(params.get("access_token"), "oauth+a/b");
  assert.equal(params.get("v"), "1.1.0");
  const prefix = "app_keyAPP-KEYformatjsonmethodds.xms.order.createtimestamp" + params.get("timestamp") + "v1.1.0";
  assert.equal(params.get("sign"), createHash("md5").update(prefix + options.body + "APP-SECRET").digest("hex"));
  assert.equal(payload.logistics_service_info.logistics_product_code, "QC");
  assert.equal(payload.sender.country, "CN");
  assert.equal(payload.recipient_info.country, "US");
  assert.equal(payload.ioss_no, "IM1234567890");
  assert.equal(payload.parcel_list[0].weight, 200);
  assert.equal(payload.parcel_list[0].parcel_value, 24);
  assert.equal(payload.parcel_list[0].declare_product_info[0].declare_product_code_qty, 2);
  assert.equal(f.snapshot().shipments[0].live.provider, "fourpx");
  assert.equal(f.snapshot().shipments[0].tracking, "4PX001");
  assert.equal((await f.service.refreshTracking(shipmentId, "admin")).tracking, "FINAL01");
  assert.equal(f.snapshot().shipments[0].carrierSync.lastMile, "FINAL01");
  assert.equal((await f.service.label(shipmentId)).type, "application/pdf");
  assert.equal(f.calls.at(-1).target.protocol, "https:");
  assert.equal(f.calls.at(-1).options.redirect, "error");
  await f.service.cancel(shipmentId, "admin");
  assert.equal(f.calls.at(-1).payload.request_no, "4PX001");
  assert.equal(f.calls.at(-1).target.searchParams.get("v"), "1.0.0");
  assert.equal(f.snapshot().orders[0].status, "待选物流");
  assert.equal(f.snapshot().inventory.find((row) => row.sku === "BM-01").quantity, 100);
  await f.service.create(f.body, "admin");
  assert.notEqual(ref, original);
  assert.match(ref, /-R2$/);
});

test("杰航按快件 JSON 提交并匹配公司单号，按支持的纸张打印，拒撤不退库存", async (t) => {
  let rejectCancel = true;
  const f = await carrierFixture(t, "jiehang", ({ method, payload }) => {
    if (!method) return new Response("%PDF-1.4\nfixture");
    const success = (rows) => ({ statusCode: "success", returnDatas: rows });
    const row = { statusCode: "success", corpBillid: "JH-BILL" };
    if (method === "searchStartChannel") return success([{ code: "JH001", cnname: "杰航小包" }]);
    if (method === "createOrder") return success([{ ...row, customerNumber: payload.OrderDatas[0].CustomerNumber }]);
    if (method === "searchOrderTracknumber") return success([{ ...row, trackNumber: "TRACK01" }]);
    if (method === "searchPrintPaper") return success([{ paperCode: "A4" }, { paperCode: "LABEL", paperName: "100*150" }]);
    if (method === "printOrderLabel") return { statusCode: "success", url: "https://xt.jiehang.net/upload/printPdf/JH.pdf" };
    if (method === "deleteOrder") return success([{ ...row, corpBillid: rejectCancel ? "OTHER" : "JH-BILL" }]);
  });
  assert.deepEqual(await f.service.channels("jiehang"), { channels: [{ code: "JH001", name: "杰航小包" }] });
  const { shipmentId } = await f.service.create(f.body, "admin");
  const { target, payload } = f.calls[1];
  assert.equal(target.href, "https://xt.jiehang.net/PostInterfaceService?method=createOrder");
  assert.deepEqual(payload.Verify, { Clientid: "CUSTOMER-ID", Token: "JH-SECRET" });
  assert.equal(payload.OrderType, "1");
  const row = payload.OrderDatas[0];
  assert.equal(row.ChannelCode, "JH001");
  assert.equal(row.TotalWeight, "0.200");
  assert.equal(row.TotalValue, "24.00");
  assert.equal(row.OrderItems[0].SingleWeight, 0.09);
  assert.equal(row.Recipient.Addres1, exampleOrder.address);
  assert.equal(f.snapshot().shipments[0].live.provider, "jiehang");
  assert.equal((await f.service.refreshTracking(shipmentId, "admin")).tracking, "TRACK01");
  assert.equal((await f.service.label(shipmentId)).type, "application/pdf");
  assert.equal(f.calls.at(-2).payload.PrintPaper, "LABEL");
  await assert.rejects(f.service.cancel(shipmentId, "admin"), /匹配/);
  assert.equal(f.snapshot().orders[0].status, "仓库处理中");
  assert.equal(f.snapshot().inventory.find((r) => r.sku === "BM-01").quantity, 98);
  rejectCancel = false;
  await f.service.cancel(shipmentId, "admin");
  assert.equal(f.calls.at(-1).payload.ProcessingType, "2");
  assert.equal(f.snapshot().tasks[0].status, "已取消");
  assert.equal(f.snapshot().inventory.find((r) => r.sku === "BM-01").quantity, 100);
  await assert.rejects(f.service.label(shipmentId), /有效/);
});

test("物流商与方案不匹配、重复提交或业务失败均不生成新物流单，错误不泄露凭证", async (t) => {
  const f = await carrierFixture(t, "jiehang", () => ({ statusCode: "success",
    returnDatas: [{ statusCode: "error", message: "未开通 JH-SECRET", corpBillid: "BAD" }] }));
  await assert.rejects(f.service.create({ ...f.body, provider: "fourpx" }, "admin"), /变更/);
  assert.equal(f.calls.length, 0);
  const results = await Promise.allSettled([f.service.create(f.body, "admin"), f.service.create(f.body, "admin")]);
  assert.equal(f.calls.length, 1);
  assert.match(results[0].reason.message, /未开通/);
  assert.doesNotMatch(results[0].reason.message, /JH-SECRET/);
  assert.match(results[1].reason.message, /正在提交/);
  assert.equal(f.snapshot().shipments.length, 0);
  assert.equal(f.snapshot().orders[0].status, "待选物流");
  await assert.rejects(createLogisticsConfigService(f.run).save("jiehang", { apiBaseUrl: "https://example.org/" }, "admin"), /正式 API 地址/);
});

test("递四方拒绝不匹配的跟踪数据、外部面单和未确认撤单", async (t) => {
  const f = await carrierFixture(t, "fourpx", ({ method }) => {
    if (method === "ds.xms.order.create") return { result: "1", data: { ds_consignment_no: "DS001" } };
    if (method === "ds.xms.order.get") return { result: "1", data: [{ consignment_info: { ds_consignment_no: "OTHER", logistics_channel_no: "WRONG" } }] };
    if (method === "ds.xms.label.get") return { result: "1", data: { label_url_info: { logistics_label: "https://example.org/test.pdf" } } };
    return { result: "0", errors: [{ error_msg: "已入库" }] };
  });
  await assert.rejects(f.service.create({ ...f.body, values: { ...f.body.values, battery: "Y" } }, "admin"), /电池类型/);
  assert.equal(f.calls.length, 0);
  const { shipmentId } = await f.service.create(f.body, "admin");
  await assert.rejects(f.service.refreshTracking(shipmentId, "admin"), /未返回匹配/);
  await assert.rejects(f.service.label(shipmentId), /可信/);
  await assert.rejects(f.service.cancel(shipmentId, "admin"), /已入库/);
  assert.equal(f.calls.length, 4);
  assert.equal(f.snapshot().shipments[0].status, "待交运");
  assert.equal(f.snapshot().shipments[0].tracking, "");
});

test("泰嘉按公司单号查运单和转单号，按运单核费，部分失败保留上次账单且不重复入账", async (t) => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  t.after(() => {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  });
  const sent = [];
  let mode = "pending";
  const f = fixture(async (url, options) => {
    sent.push({ url, body: options.body });
    if (url.endsWith("action=getTransBillidByCorpBillid"))
      return new Response("<GetOrderBillid><Ack>true</Ack><ReBillidArr><corpbillid>TS1</corpbillid><billid>WAY1</billid><transbillid>LAST1</transbillid></ReBillidArr></GetOrderBillid>");
    if (url.endsWith("/APITrackService?action=track"))
      return new Response("<TrackService><Ack>true</Ack><Track><billid>WAY1</billid></Track><Trackitem><sdate>2026-12-17 10:00</sdate><place>GB</place><intro>已交接</intro></Trackitem></TrackService>");
    if (url.endsWith("/PostInterfaceService?method=searchOrderAmt")) {
      const row = mode === "pending" ? { billid: "WAY1", statusCode: "error", message: "还未核单！" } :
        { statusCode: "success", billid: mode === "wrong" ? "WAY2" : "WAY1", ccyCode: "RMB",
          freightAmt: mode === "wrong" ? "999" : "28.390", otherAmt: "0.101", weight: "0.043" };
      return Response.json({ statusCode: "success", datas: [row] });
    }
    throw new Error("unexpected API");
  });
  await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180/WebCOrder" }, "admin");
  const { result } = await f.serviceWorkspace.mutate({ action: "recordLiveShipment", revision: 0,
    operationId: crypto.randomUUID(), args: ["ORD-LIVE", { ...f.shipmentValues, fee: 23 },
      { provider: "takesend", corpBillid: "TS1", tracking: "", customerNumber: "REF" }] }, "admin", true);
  const id = result.shipmentId;
  const snapshot = () => JSON.parse(f.values.get(workspacePrefix() + ":data"));
  const before = snapshot();
  const sync = () => f.service.syncShipment(id, "admin");
  assert.deepEqual((await sync()).issues, ["待核单"]);
  assert.equal(snapshot().shipments[0].carrierSync.bill, undefined);
  assert.match(new URLSearchParams(sent[0].body).get("xml"), /<corpbillid>TS1<\/corpbillid>/);
  assert.match(new URLSearchParams(sent[1].body).get("xml"), /<billid>WAY1<\/billid>/);
  assert.deepEqual(JSON.parse(sent[2].body), { clientid: "CID", token: "TOKEN", billid: "WAY1" });
  mode = "billed";
  await sync();
  await sync();
  const saved = snapshot().shipments[0];
  assert.equal(saved.tracking, "WAY1");
  assert.equal(saved.fee, 23);
  assert.equal(saved.carrierSync.lastMile, "LAST1");
  assert.equal(saved.carrierSync.scans.length, 1);
  assert.equal(saved.carrierSync.scans[0].text, "已交接");
  assert.equal(saved.carrierSync.bill.currency, "CNY");
  assert.equal(saved.carrierSync.bill.total, "28.491");
  assert.equal(saved.carrierSync.bill.settlementKg, "0.043");
  assert.equal(saved.events.length, 2);
  mode = "wrong";
  assert.deepEqual((await sync()).issues, ["费用查询失败"]);
  assert.deepEqual(snapshot().shipments[0].carrierSync.bill, saved.carrierSync.bill);
  assert.deepEqual(snapshot().tasks, before.tasks);
  assert.deepEqual(snapshot().inventory, before.inventory);
  assert.deepEqual(snapshot().orders, before.orders);
  assert.ok(sent.every((req) => req.url.startsWith("http://k5.takesend.com:8180/")));
  await assert.rejects(f.serviceWorkspace.mutate({ action: "recordCarrierSync", operationId: crypto.randomUUID(),
    revision: snapshot().revision, args: [id, { bill: { total: "1" } }] }, "admin"), /请求无效/);
});

test("递四方按参考号匹配字符串费用，渠道换号和轨迹一起回写，明细不重复相加", async (t) => {
  let ref, wrong = false;
  const f = await carrierFixture(t, "fourpx", ({ method, payload }) => {
    let data;
    if (method === "ds.xms.order.create") {
      ref = payload.ref_no;
      data = { ds_consignment_no: "DS1", ref_no: ref, "4px_tracking_no": "4PX1" };
    } else if (method === "ds.xms.order.get") data = [{ consignment_info: {
      ds_consignment_no: "DS1", ref_no: ref, "4px_tracking_no": "4PX1", logistics_channel_no: "LAST1",
      logistics_channel_name: "Delivery" }, parcel_confirm_info: { confirm_parcel_charge_weight: "230" } }];
    else if (method === "ds.xms.order.getFreight") data = JSON.stringify({
      "4px_tracking_no": "4PX1", ref_no: wrong ? "OTHER" : ref, currency: "CNY", total_fee: wrong ? "1" : "26.88",
      subs: [{ currency: "CNY", fee_name: "操作费", fee_amount: "2.50" }],
    });
    else if (method === "tr.order.tracking.get") data = { deliveryOrderNo: "4PX1",
      trackingList: [{ occurDatetime: "2026-12-17 12:00", occurLocation: "London", trackingContent: "Arrived" }] };
    return { result: "1", data };
  });
  const { shipmentId } = await f.service.create(f.body, "admin");
  assert.deepEqual((await f.service.syncShipment(shipmentId, "admin")).issues, []);
  const saved = f.snapshot().shipments[0];
  assert.equal(saved.tracking, "LAST1");
  assert.equal(saved.carrierSync.chargeGrams, 230);
  assert.equal(saved.carrierSync.carrier, "Delivery");
  assert.equal(saved.carrierSync.scans[0].location, "London");
  assert.equal(saved.carrierSync.bill.total, "26.88");
  assert.equal(saved.carrierSync.bill.items.length, 1);
  assert.equal(f.calls[2].payload.deliveryOrderNo, "4PX1");
  assert.equal(f.calls[3].payload.request_no, "4PX1");
  assert.equal(f.calls[3].target.searchParams.get("v"), "1.0.0");
  wrong = true;
  assert.deepEqual((await f.service.syncShipment(shipmentId, "admin")).issues, ["费用查询失败"]);
  assert.equal(f.snapshot().shipments[0].carrierSync.bill.total, "26.88");
});

test("杰航仅查快件转单号和轨迹，不使用报价或仓储账单冒充快件费用", async (t) => {
  const f = await carrierFixture(t, "jiehang", ({ method }) => {
    const row = { statusCode: "success", corpBillid: "JH1", trackNumber: "WAY1" };
    if (method === "searchTrack") {
      row.track = { transBillid: "LAST1" };
      row.items = [{ dateTime: "2026-12-17 10:30", info: "派送中", location: "Denver" }];
    }
    return { statusCode: "success", returnDatas: [row] };
  });
  const { shipmentId } = await f.service.create(f.body, "admin");
  await f.service.syncShipment(shipmentId, "admin");
  assert.deepEqual(f.calls.map((c) => c.method), ["createOrder", "searchOrderTracknumber", "searchTrack"]);
  assert.equal(f.calls.at(-1).payload.Datas[0].TrackNumber, "WAY1");
  const { carrierSync } = f.snapshot().shipments[0];
  assert.equal(carrierSync.lastMile, "LAST1");
  assert.equal(carrierSync.scans[0].text, "派送中");
  assert.equal(carrierSync.bill, undefined);
});

test("泰嘉相同账号渠道复用纸张结果，每次仍取得当前官方文件", async (t) => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  t.after(() => {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  });
  let paperCalls = 0, labelCalls = 0;
  const f = fixture(async (url, options) => {
    if (String(url).includes("getPageLabelByChannelCode")) {
      paperCalls++;
      assert.ok(options.signal);
      return Response.json({ StatusCode: true, pagerList: [{ pagerCode: "100-150", pagerName: "E邮宝长" }] });
    }
    if (String(url).includes("getOrderPrintLabel")) {
      labelCalls++;
      return new Response('<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/test.pdf</printurl></printlabel>');
    }
    return new Response("%PDF-1.4\nfixture");
  });
  await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
  f.data.shipments.push({ id: "SHP-CACHE", orderId: "ORD-LIVE", events: [], weight: 100, fee: 0,
    channel: "EU_V", live: { provider: "takesend", corpBillid: "CORP1" } });
  f.values.set(workspacePrefix() + ":data", JSON.stringify(f.data));
  await f.service.label("SHP-CACHE");
  await f.service.label("SHP-CACHE");
  assert.equal(paperCalls, 1);
  assert.equal(labelCalls, 2);
});

test("泰嘉可连续选择短版、长版、短版，按所选尺寸调用模板", async (t) => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  t.after(() => {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  });
  const papers = [];
  let shortOnly = false;
  const f = fixture(async (url, options) => {
    if (String(url).includes("getPageLabelByChannelCode")) return Response.json({ StatusCode: true, pagerList: [
      { pagerCode: "SQUARE", pagerName: "E邮宝短" },
      ...(!shortOnly ? [{ pagerCode: "TALL", pagerName: "E邮宝长" }] : []),
    ] });
    if (String(url).includes("getOrderPrintLabel")) {
      papers.push(/<paper>([^<]+)<\/paper>/.exec(new URLSearchParams(options.body).get("xml"))[1]);
      if (shortOnly && papers.at(-1) === "100-150")
        return new Response('<printlabel><Ack>false</Ack><Error>该渠道不支持此纸张</Error></printlabel>');
      return new Response('<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/test.pdf</printurl></printlabel>');
    }
    return new Response("%PDF-1.4\nfixture");
  });
  await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
  f.data.shipments.push({ id: "SHP-SIZE", orderId: "ORD-LIVE", events: [], weight: 100, fee: 0,
    channel: "EU_V", labelSettings: { paper: "100×100mm" }, live: { provider: "takesend", corpBillid: "CORP1" } });
  f.values.set(workspacePrefix() + ":data", JSON.stringify(f.data));
  await f.service.label("SHP-SIZE");
  await f.service.label("SHP-SIZE", "100-150");
  await f.service.label("SHP-SIZE", "100-100");
  assert.deepEqual(papers, ["SQUARE", "TALL", "SQUARE"]);
  await assert.rejects(f.service.label("SHP-SIZE", "invalid"), /请选择/);
  shortOnly = true;
  f.data.shipments[0].channel = "SHORT-ONLY";
  f.values.set(workspacePrefix() + ":data", JSON.stringify(f.data));
  await assert.rejects(f.service.label("SHP-SIZE", "100-150"), /面单/);
  assert.equal(papers.at(-1), "100-150", "所选长版应实际提交给泰嘉判断");
  await f.service.label("SHP-SIZE", "100-100");
  assert.equal(papers.at(-1), "SQUARE");
});

test("待回填按包裹自动同步发货和尾程单号，跨设备限频且不查费，不推进回填", async (t) => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 10).toString("base64");
  t.after(() => {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  });
  const requests = [];
  let mode = "new";
  const f = fixture(async (url) => {
    requests.push(url);
    if (url.endsWith("action=getTransBillidByCorpBillid")) {
      const tracking = mode === "new" ? "WAY-A" : "WAY-B";
      const lastMile = mode === "new" ? "000123GB" : "";
      return new Response(`<GetOrderBillid><Ack>true</Ack>
        <ReBillidArr><corpbillid>OTHER</corpbillid><billid>WRONG</billid><transbillid>OTHER-LOCAL</transbillid></ReBillidArr>
        <ReBillidArr><corpbillid>TS1</corpbillid><billid>${tracking}</billid><transbillid>${lastMile}</transbillid></ReBillidArr></GetOrderBillid>`);
    }
    if (url.endsWith("action=track")) return new Response(`<TrackService><Ack>true</Ack><Track>
      <billid>WAY-B</billid><transbillid>${mode === "fallback" ? "NEW-LOCAL" : ""}</transbillid></Track></TrackService>`);
    throw new Error("不应请求费用、面单或下单接口");
  });
  await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN",
    apiBaseUrl: "http://k5.takesend.com:8180/WebCOrder" }, "admin");
  const mutate = async (action, args) => (await f.serviceWorkspace.mutate({
    action, revision: (await f.serviceWorkspace.read()).data.revision, operationId: crypto.randomUUID(), args,
  }, "admin", true)).result;
  const { shipmentId } = await mutate("recordLiveShipment", ["ORD-LIVE", f.shipmentValues,
    { provider: "takesend", corpBillid: "TS1", tracking: "", customerNumber: "REF" }]);
  const sync = () => f.service.syncShipment(shipmentId, "admin", true);
  const nextInterval = () => f.values.delete(workspacePrefix() + ":auto-tracking:returns:" + shipmentId);
  mode = "pending";
  await sync();
  const waiting = (await f.serviceWorkspace.read()).data;
  assert.equal(waiting.shipments[0].tracking, "WAY-B");
  assert.equal(waiting.shipments[0].carrierSync.lastMile, undefined);
  assert.equal(waiting.returns.length, 0);
  assert.deepEqual(await sync(), { skipped: true });
  assert.equal(requests.length, 2);
  requests.length = 0;
  mode = "new";
  await mutate("shipOrder", [shipmentId, { confirmed: true }]);
  const before = (await f.serviceWorkspace.read()).data;
  const ret = before.returns[0];
  await assert.rejects(mutate("confirmReturn", [ret.id]), /尾程单号/);
  await Promise.all([sync(), sync()]);
  const saved = (await f.serviceWorkspace.read()).data;
  assert.equal(requests.length, 1);
  assert.equal(saved.shipments[0].tracking, "WAY-A");
  assert.equal(saved.shipments[0].carrierSync.lastMile, "000123GB");
  assert.equal(saved.shipments[0].carrierSync.checkedAt, undefined);
  assert.deepEqual(saved.returns, before.returns);
  assert.deepEqual(saved.tasks, before.tasks);
  nextInterval();
  assert.deepEqual(await sync(), { unchanged: true });
  assert.equal((await f.serviceWorkspace.read()).data.revision, saved.revision);
  nextInterval();
  mode = "pending";
  await sync();
  const changed = (await f.serviceWorkspace.read()).data.shipments[0];
  assert.equal(changed.tracking, "WAY-B");
  assert.equal(changed.carrierSync.lastMile, undefined);
  await assert.rejects(mutate("confirmReturn", [ret.id]), /尾程单号/);
  mode = "fallback";
  nextInterval();
  await sync();
  assert.equal((await f.serviceWorkspace.read()).data.shipments[0].carrierSync.lastMile, "NEW-LOCAL");
  await mutate("confirmReturn", [ret.id]);
  nextInterval();
  assert.deepEqual(await sync(), { skipped: true });
  assert.ok(requests.every((url) => /action=(getTransBillidByCorpBillid|track)$/.test(url)));
});
