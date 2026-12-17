import test from "node:test";
import assert from "node:assert/strict";
import { freightSummary, freightRows, shippingAddress, destinationWarning, customsDeclarationDetails, itemVariationValue, pickingOrderHeader, WorkspaceUI } from "../dist/workspace.js";

test("order cards read inline size and color fields from extracted variation text", () => {
  const variation = "Material Steel Primary Color Rust Size 25 x 18 cm Finish Matte";
  assert.equal(itemVariationValue(variation, ["Color", "Primary Color"]), "Rust");
  assert.equal(itemVariationValue(variation, ["Size", "Dimensions"]), "25 x 18 cm");
});

test("order card variation parsing keeps punctuation inside a value", () => {
  assert.equal(itemVariationValue("Size: 10, 20 cm; Color: Black, White", ["Size"]), "10, 20 cm");
  assert.equal(itemVariationValue("Size: 10, 20 cm; Color: Black, White", ["Color"]), "Black, White");
});

test("order cards read a size value placed on the line after the Size keyword", () => {
  assert.equal(itemVariationValue("Material Steel\nSize\n25 cm\nColor\nRust", ["Size"]), "25 cm");
  assert.equal(itemVariationValue("Material Steel\nSize\n25 cm\nColor\nRust", ["Color"]), "Rust");
});

test("multi-item order cards render every product image", () => {
  const html = WorkspaceUI.prototype.orderCards.call({ selected: new Set() }, [{
    id: "ORDER-1", number: "ORDER-1", externalId: "123", craftCategory: "普货", status: "待复核",
    recipient: "Buyer", store: "Store", country: "US", city: "Denver", currency: "USD", amount: 30,
    quantity: 3, items: [
      { title: "First", quantity: 1, imageFileId: "IMG-1", variation: "Size: 10 cm; Color: Gold" },
      { title: "Second", quantity: 2, imageFileId: "IMG-2", variation: "Size: 20 cm; Color: Silver" },
    ],
  }]);
  assert.equal((html.match(/class="product-thumb"/g) || []).length, 2);
  assert.match(html, /data-image-file="IMG-1"/);
  assert.match(html, /data-image-file="IMG-2"/);
});

test("available proxy-print cards expose item checks and direct print actions", () => {
  const order = {
    id: "ORDER-1", number: "ORDER-1", externalId: "123", craftCategory: "普货", status: "仓库处理中",
    proxyPrintStatus: "有货", proxyPrintType: "库存货", recipient: "Buyer", store: "Store", country: "US",
    items: [
      { title: "First", sku: "SKU-1", quantity: 1, imageFileId: "IMG-1", variation: "Size: 10 cm; Color: Gold", customization: "Engrave: Alice\nDate: 2026" },
      { title: "Second", sku: "SKU-2", quantity: 2, imageFileId: "IMG-2", variation: "Size: 20 cm; Color: Silver" },
    ],
  };
  const html = WorkspaceUI.prototype.proxyPrintOrders.call({
    query: "",
    data: { shipments: [], tasks: [{ id: "TASK-1", orderId: order.id, warehouse: "东京仓", status: "待领取" }] },
  }, [order]);
  assert.equal((html.match(/class="proxy-print-product"/g) || []).length, 2);
  assert.match(html, /尺寸[\s\S]*10 cm[\s\S]*数量[\s\S]*× 1[\s\S]*颜色[\s\S]*Gold/);
  assert.match(html, /proxy-print-customization[\s\S]*定制内容[\s\S]*Engrave: Alice\nDate: 2026/);
  assert.match(html, /data-action="print-proxy-label"/);
  assert.match(html, /data-action="print-proxy-picking"/);
  const live = WorkspaceUI.prototype.proxyPrintOrders.call({
    query: "", data: { shipments: [{ id: "SHP-LIVE", orderId: order.id, status: "待交运", live: { provider: "takesend", corpBillid: "TS2612153223349" } }],
      tasks: [{ id: "TASK-1", orderId: order.id, warehouse: "东京仓", status: "待打印" }] },
  }, [order]);
  assert.doesNotMatch(live, /data-action="print-official"/);
  assert.match(live, /泰嘉公司单号：[\s\S]*TS2612153223349[\s\S]*物流单号：承运商暂未返回/);
  assert.doesNotMatch(live, /打印泰嘉面单/);
  assert.doesNotMatch(live, /data-action="print-proxy-label"/);
  assert.match(html, /data-action="open-proxy-task"/);
  const missing = WorkspaceUI.prototype.proxyPrintOrders.call({
    query: "", data: { shipments: [{ id: "SHP-LIVE", orderId: order.id, status: "待交运", live: { provider: "takesend", corpBillid: "TS2612153223349" } }], tasks: [] },
  }, [{ ...order, proxyPrintStatus: "缺货" }]);
  assert.doesNotMatch(missing, /data-action="print-official"/);
  assert.match(missing, /data-action="refresh-proxy-tracking" data-id="SHP-LIVE"/);
  assert.match(missing, /data-action="ship-order" data-id="SHP-LIVE"/);
  assert.doesNotMatch(missing, /下载面单/);
  assert.doesNotMatch(missing, /打印演练/);
});

test("泰嘉打印按钮取得官方文件后直接唤起浏览器打印", async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  let printed = 0, released = 0, sheet;
  const classes = new Set();
  const area = {
    classList: { add(...names) { names.forEach((name) => classes.add(name)); }, remove(...names) { names.forEach((name) => classes.delete(name)); } },
    replaceChildren() { sheet = undefined; },
    append(value) { sheet = value; },
  };
  const image = { naturalWidth: 100, naturalHeight: 100, async decode() {} };
  globalThis.document = {
    querySelector(selector) { assert.equal(selector, "#printArea"); return area; },
    createElement(name) {
      if (name === "img") return image;
      assert.equal(name, "section");
      return { append(value) { assert.equal(value, image); } };
    },
  };
  globalThis.window = { print() { printed++; assert.equal(sheet.className, "official-label-page official-paper-square"); } };
  URL.createObjectURL = () => "blob:official-label";
  URL.revokeObjectURL = () => { released++; };
  try {
    await WorkspaceUI.prototype.prepareOfficialPrint.call({
      fetchOfficialLabel: async () => new Blob(["PNG"], { type: "image/png" }),
      officialPaperClass: WorkspaceUI.prototype.officialPaperClass,
    }, "SHP-LIVE", () => {});
    assert.equal(printed, 1);
    assert.equal(released, 1);
    assert.equal(classes.size, 0);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test("已向泰嘉下单的订单仍列在物流选择页的已提交列表中", () => {
  const order = { id: "ORDER-1", number: "ETSY-#4257125066", status: "仓库处理中",
    recipient: "Buyer", country: "GB", product: "Wall Decor" };
  const html = WorkspaceUI.prototype.shipping.call({
    data: { orders: [order], shipments: [{ id: "SHP-1", orderId: order.id, status: "待交运",
      createdAt: "2026-12-15T08:38:16Z", live: { provider: "takesend", corpBillid: "TS2612153024719" } }],
    presets: [] },
    selection: "", matches: () => true, heading: () => "", toolbar: () => "",
    panel: (title, content) => title + content, shippingProducts: () => "",
  });
  assert.match(html, /已提交泰嘉的订单/);
  assert.match(html, /ETSY-#4257125066/);
  assert.match(html, /TS2612153024719/);
  assert.match(html, /data-action="order" data-id="ORDER-1"/);
  assert.match(html, /data-action="print-official" data-id="SHP-1"/);
  assert.match(html, /data-action="cancel-live-shipment" data-id="SHP-1"/);
  assert.doesNotMatch(html, /data-action="shipping-draft"/);
});

test("picking slips retain platform and business order numbers", () => {
  const html = pickingOrderHeader({ externalId: "0012345678", number: "ETSY-0012345678" });
  assert.match(html, />订单号</);
  assert.match(html, />0012345678</);
  assert.match(html, /业务单号：ETSY-0012345678/);
  assert.doesNotMatch(pickingOrderHeader({ number: "ORDER-ONLY" }), /业务单号/);
});

test("customs declaration details keep VAT, HS code and EU identifiers", () => {
  assert.deepEqual(customsDeclarationDetails({
    name: "壁挂饰品", englishName: "Wall Decor", hsCode: "7211900000",
    material: "铁", usage: "Wall Decor", value: 1.02, currency: "USD",
    manufacturerId: "MFR-1", euMPid: "gb-bxg", euNsPid: "bxg-ty", euSPid: "STD-1",
  }, "VAT-001"), [
    ["VAT / 税号", "VAT-001"], ["报关品类", "壁挂饰品"], ["英文申报名", "Wall Decor"],
    ["海关编码", "7211900000"], ["材质", "铁"], ["用途", "Wall Decor"],
    ["申报金额", "1.02 USD"], ["制造商识别码", "MFR-1"], ["欧盟 M-PID", "gb-bxg"],
    ["欧盟 NS-PID", "bxg-ty"], ["欧盟 S-PID", "STD-1"],
  ]);
});

test("草稿显示国家、收件人和完整地址，跨目的地方案给出核对提示", () => {
  const order = { country: "GB", recipient: "A & B", address: "<Road 1>", address2: "Apt 2",
    district: "District", city: "London", state: "England", postal: "W1", phone: "+44 00" };
  const html = shippingAddress(order);
  assert.match(html, /英国（GB）/);
  assert.match(html, /A &amp; B · \+44 00/);
  assert.match(html, /&lt;Road 1&gt;, Apt 2, District, London, England, W1/);
  assert.doesNotMatch(html, /<Road|undefined/);
  const preset = { provider: "其他", providerName: "泰嘉物流", channel: "US_E_V" };
  assert.match(destinationWarning({ country: "CH" }, preset), /瑞士（CH）.*US/);
  assert.equal(destinationWarning(order, { ...preset, channel: "UK_V" }), "");
  assert.equal(destinationWarning(order, { ...preset, channel: "EU_V" }), "");
  assert.equal(destinationWarning(order, { countries: "US, gb" }), "");
  assert.match(destinationWarning(order, { countries: "CA,US" }), /英国/);
});

test("核算按币种精确合计，排除撤销和演练单，待出账和零费用可区分", () => {
  const live = { provider: "takesend", corpBillid: "BILL" };
  const billed = (currency, total) => ({ live, fee: 5, carrierSync: {
    checkedAt: "today", bill: { checkedAt: "today", currency, total, items: [] },
  } });
  const shipments = [billed("CNY", "0.10"), billed("CNY", "0.200"), billed("USD", "2.11"),
    billed("USD", "0.00"), { live, fee: 3, carrierSync: { checkedAt: "today" } },
    { ...billed("EUR", "99"), status: "已取消" }, { fee: 120 }];
  const summary = freightSummary(shipments);
  assert.match(summary, /正式单 5 笔.*已获取账单 4 笔.*CNY 0.30.*USD 2.11/);
  assert.doesNotMatch(summary, /EUR/);
  const rows = freightRows(shipments, []);
  assert.equal(rows.length, 5);
  assert.equal(rows[3].账单合计, "0.00");
  assert.equal(rows[4].账单合计, undefined);
  assert.equal(rows[4].查费状态, "待核单");
});
