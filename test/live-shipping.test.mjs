import test from "node:test";
import assert from "node:assert/strict";
import { sharedFixture, exampleOrder } from "./shared-fixture.mjs";
import { emptyWorkspace } from "../dist/workspace-sharing.js";
import { workspacePrefix } from "../lib/shared-workspace.mjs";
import { createLogisticsConfigService } from "../lib/logistics-config.mjs";
import { createLiveShippingService } from "../lib/live-shipping.mjs";
import { prepareTakesendOrder, parseTakesendCreated, parseTakesendDeleted, parseTakesendLabel, parseTakesendTracking,
  takesendCustomerNumber, takesendOrderReference } from "../lib/takesend-webcorder.mjs";

function fixture(fetcher) {
  const base = sharedFixture();
  const run = async ([command, ...args] = []) => {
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
  return { ...base, run, data, shipmentValues, service: createLiveShippingService(run, fetcher) };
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
        assert.match(xml, /<paper>100-150<\/paper>/);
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

test("泰嘉 EU_V 渠道使用其明确支持的 100×100 标签", async () => {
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
          { pagerCode: "A4-6-1", pagerName: "A4 (2 orders + distribution)" },
        ] }), { status: 200 });
      }
      if (String(url).includes("action=getOrderPrintLabel")) {
        assert.match(new URLSearchParams(options.body).get("xml"), /<paper>100-100<\/paper>/);
        return new Response("<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/EU_V.pdf</printurl></printlabel>", { status: 200 });
      }
      return new Response("%PDF-1.4\nfixture", { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-EU", orderId: "ORD-LIVE", events: [], status: "待交运", weight: 100, fee: 0,
      channel: "EU_V", labelSettings: { paper: "100×150mm" },
      live: { provider: "takesend", corpBillid: "TS2612153054807" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    const label = await f.service.label("SHP-EU");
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
          ] }), { status: 200 });
        }
        if (String(url).includes("action=getOrderPrintLabel")) {
          assert.match(new URLSearchParams(options.body).get("xml"), /<paper>A4-6-3<\/paper>/);
          return new Response("<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/OK.pdf</printurl></printlabel>");
        }
        return new Response("%PDF-1.4\nfixture");
      });
      await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
      f.data.shipments.push({ id: `SHP-${channel}`, orderId: "ORD-LIVE", events: [], status: "待交运", weight: 100, fee: 0,
        channel, labelSettings: { paper: "100×150mm" }, live: { provider: "takesend", corpBillid: "CORP1" } });
      f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
      assert.equal((await f.service.label(`SHP-${channel}`)).type, "application/pdf");
    }
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉明确拒绝其他渠道纸张且列出 100×100 时只重试一次", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 15).toString("base64");
  try {
    const papers = [];
    const f = fixture(async (url, options) => {
      if (String(url).includes("action=getOrderPrintLabel")) {
        const paper = /<paper>([^<]+)<\/paper>/.exec(new URLSearchParams(options.body).get("xml"))?.[1];
        papers.push(paper);
        return new Response(paper === "100-150"
          ? "<printlabel><Ack>false</Ack><Errror>打印标签异常：只支持【LABEL(100*100),A4】纸张</Errror></printlabel>"
          : "<printlabel><Ack>true</Ack><printurl>http://k5.takesend.com:8180/printPdf/OK.pdf</printurl></printlabel>", { status: 200 });
      }
      return new Response("%PDF-1.4\nfixture", { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-PAPER", orderId: "ORD-LIVE", events: [], status: "待交运", weight: 100, fee: 0,
      channel: "USEX6", labelSettings: { paper: "100×150mm" },
      live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    assert.equal((await f.service.label("SHP-PAPER")).type, "application/pdf");
    assert.deepEqual(papers, ["100-150", "100-100"]);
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
