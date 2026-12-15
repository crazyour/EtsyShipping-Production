const fail = (status, message) => Object.assign(new Error(message), { status });
const str = (value) => String(value ?? "").trim();
const required = (value, label) => {
  const result = str(value);
  if (!result || /演练|DEMO|测试地址/i.test(result)) throw fail(400, `真实打单前请填写${label}。`);
  return result;
};

export function takesendEndpoint(base, method) {
  const url = new URL(base);
  if (url.origin !== "http://k5.takesend.com:8180" || url.pathname !== "/" || url.search || url.hash || url.username || url.password)
    throw fail(400, "泰嘉正式 API 地址必须是已核准的 http://k5.takesend.com:8180 根地址。");
  return `${url.origin}/PostInterfaceService?method=${method}`;
}

export function prepareTakesendOrder(data, orderId, values, credentials) {
  const order = data.orders.find((row) => row.id === orderId && !row.archived);
  const preset = data.presets.find((row) => row.id === values.preset && row.enabled);
  const warehouse = data.warehouses.find((row) => row.name === values.warehouse && row.enabled);
  const category = data.customsCategories.find((row) => row.id === values.customsCategoryId && row.enabled);
  if (!order || order.status !== "待选物流") throw fail(400, "请先完成订单复核，且同一订单只能正式下单一次。");
  if (!preset || (preset.provider === "其他" ? preset.providerName : preset.provider) !== "泰嘉物流") throw fail(400, "请选择泰嘉物流的已启用产品。");
  if (!warehouse || !category) throw fail(400, "请选择有效的发货仓库和报关品类。");
  const channel = required(preset.channel, "泰嘉渠道代码");
  const weight = Number(values.weight);
  if (!Number.isFinite(weight) || weight <= 0) throw fail(400, "请填写实际包裹重量。");
  if (preset.weightLimit && weight > Number(preset.weightLimit)) throw fail(400, "包裹重量超过渠道上限。");
  if (preset.countries && !preset.countries.toUpperCase().split(/[,，\s]+/).includes(str(order.country).toUpperCase()))
    throw fail(400, "该泰嘉渠道不支持订单目的国。");
  const country = required(order.country, "收件国家二字码").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw fail(400, "收件国家必须是二字码。");
  const senderCountry = required(warehouse.country, "仓库发件国家二字码").toUpperCase();
  if (!/^[A-Z]{2}$/.test(senderCountry)) throw fail(400, "仓库发件国家必须是二字码。");
  const items = order.items?.length ? order.items : [{ sku: order.sku, quantity: order.quantity, title: order.product }];
  const orderItems = items.map((item, index) => {
    const sku = data.skus.find((row) => row.code === item.sku && row.enabled);
    if (!sku) throw fail(400, `第 ${index + 1} 件商品缺少已启用的 SKU 申报资料。`);
    const price = Number(sku.value || category.value), singleWeight = Number(sku.weight);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(singleWeight) || singleWeight <= 0)
      throw fail(400, `第 ${index + 1} 件商品缺少申报价值或单件重量。`);
    const currency = required(sku.currency || category.currency, "商品申报币种");
    return {
      Sku: sku.code, Cnname: required(category.name, "中文申报名"),
      Enname: required(sku.englishName || category.englishName, "英文申报名"),
      Price: price.toFixed(2), SingleWeight: (singleWeight / 1000).toFixed(3),
      Num: String(item.quantity), Money: currency, Unit: "PCS",
      CustomsCode: str(sku.hsCode || category.hsCode),
      Origin: str(sku.origin), Texture: str(sku.material || category.material),
      Application: str(sku.usage || category.usage),
    };
  });
  if (new Set(orderItems.map((item) => item.Money)).size !== 1) throw fail(400, "同一包裹的申报币种须一致。");
  const body = {
    Verify: { Clientid: required(credentials.clientId, "泰嘉客户编码"), Token: required(credentials.authToken, "泰嘉 API 验证码") },
    OrderType: "1",
    OrderDatas: [{
      CustomerNumber: required(order.number, "业务单号"), ChannelCode: channel, CountryCode: country,
      TotalWeight: (weight / 1000).toFixed(3),
      TotalValue: orderItems.reduce((sum, item) => sum + Number(item.Price) * Number(item.Num), 0).toFixed(2),
      Number: "1", Note: str(order.notes).slice(0, 200),
      Recipient: {
        Name: required(order.recipient, "收件人"), Addres1: required(order.address, "收件地址"),
        Addres2: str(order.address2), Tel: required(order.phone, "收件电话"),
        Province: required(order.state || order.district, "收件州省"),
        City: required(order.city, "收件城市"), Post: required(order.postal, "收件邮编"), Email: str(order.email),
      },
      Sender: {
        Name: required(warehouse.sender, "仓库发件人"),
        Addres: required(warehouse.address, "仓库发件地址"),
        Tel: required(warehouse.phone, "仓库发件电话"),
        Post: required(warehouse.postal, "仓库发件邮编"),
        City: required(warehouse.city, "仓库发件城市"), Country: senderCountry,
      },
      OrderItems: orderItems,
    }],
  };
  return { order, preset, warehouse, category, body };
}

export async function callTakesend(base, method, body, fetcher = fetch) {
  const unknown = method === "createOrder"
    ? "泰嘉请求结果未知，请在泰嘉后台核对业务单号，勿重复提交。"
    : "泰嘉面单接口暂不可用，请稍后重试。";
  let response;
  try {
    response = await fetcher(takesendEndpoint(base, method), {
      method: "POST", headers: { "Content-Type": "application/json;charset=UTF-8" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw fail(502, unknown);
  }
  let result;
  let raw;
  try {
    if (Number(response.headers.get("content-length") || 0) > 1_000_000) throw new Error();
    raw = await response.text();
    if (raw.length > 1_000_000) throw new Error();
  } catch { throw fail(502, unknown); }
  try { result = JSON.parse(raw); } catch { /* Keep the vendor's text response for diagnosis. */ }
  const token = str(body?.Verify?.Token);
  const clientId = str(body?.Verify?.Clientid);
  const redact = (value) => {
    let safe = String(value || "");
    if (token) safe = safe.replaceAll(token, "[密钥已隐藏]");
    if (clientId) safe = safe.replaceAll(clientId, "[客户编码已隐藏]");
    return safe;
  };
  const vendorDetail = () => {
    const row = Array.isArray(result?.returnDatas) ? result.returnDatas[0] : null;
    const detail = [row?.message, result?.message, result?.msg, result?.error]
      .find((value) => typeof value === "string" && value.trim()) || raw;
    return redact(detail).trim().slice(0, 500) || "未返回可读错误内容";
  };
  if (!response.ok) throw fail(502, `泰嘉接口 HTTP ${response.status}：${vendorDetail()}`);
  if (!result || typeof result !== "object")
    throw fail(502, `泰嘉接口返回非 JSON：${vendorDetail()}`);
  for (const row of [result, ...(Array.isArray(result.returnDatas) ? result.returnDatas : [])])
    if (row && typeof row === "object")
      for (const key of ["message", "msg", "error"])
        if (typeof row[key] === "string") row[key] = redact(row[key]);
  return result;
}

export function parseTakesendCreated(result, customerNumber) {
  const row = Array.isArray(result?.returnDatas) ? result.returnDatas.find((item) => str(item.customerNumber) === customerNumber) : null;
  const detail = str(row?.message || result?.message || result?.msg || result?.error).slice(0, 200);
  if (result?.statusCode === "error" || row?.statusCode === "error")
    throw fail(422, `泰嘉拒绝下单：${detail || "请核对渠道和地址资料"}`);
  if (result?.statusCode !== "success" || row?.statusCode !== "success" || !str(row.corpBillid))
    throw fail(502, `泰嘉返回结果无法确认${detail ? `：${detail}` : ""}，请在泰嘉后台核对业务单号，勿重复提交。`);
  return { corpBillid: str(row.corpBillid).slice(0, 100), tracking: str(row.trackNumber).slice(0, 100), customerNumber };
}
