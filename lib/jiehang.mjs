// Kingtrans K5 快件订单 (OrderType 1) https://api.kingtrans.net/api-108918035
import { fail, required, str, postJson, officialLabel } from "./carrier-common.mjs";

function createPayload(parcel) {
  const { order, warehouse, preset, category, country, origin, customerNumber, tax, total, weight } = parcel;
  const items = parcel.declarations.map((item) => {
    if (!Number.isFinite(item.grams) || item.grams <= 0) throw fail(400, "请填写杰航申报单件重量，或在 SKU 模板中维护重量。");
    return { Sku: item.sku, Cnname: item.cn, Enname: item.en, Price: item.price, SingleWeight: item.grams / 1000,
      Num: item.qty, Money: item.currency, Unit: "PCS", Texture: item.material, Application: item.usage,
      CustomsCode: item.hs, Origin: item.origin, AsinNo: category.euMPid || undefined,
      Nspid: category.euNsPid || undefined, Spid: category.euSPid || undefined };
  });
  return { OrderType: "1", OrderDatas: [{
    CustomerNumber: customerNumber, ChannelCode: required(preset.channel, "杰航渠道代码"), CountryCode: country,
    TotalWeight: (weight / 1000).toFixed(3), TotalValue: total.toFixed(2), Number: 1, GoodsType: "WPX",
    Salesplatform: "Etsy", VatNumber: tax || undefined, TariffType: /^IM\d{10}$/i.test(tax) ? "1300" : undefined,
    Recipient: { Name: order.recipient, Company: order.company, Addres1: order.address, Addres2: order.address2,
      Tel: order.phone, Mobile: order.phone, Province: order.state, Area: order.district, City: order.city,
      Post: order.postal, Email: order.email },
    Sender: { Name: warehouse.sender, Company: warehouse.company, Addres: warehouse.address,
      Tel: warehouse.phone, Mobile: warehouse.phone, Post: warehouse.postal, Province: warehouse.state,
      City: warehouse.city, Email: warehouse.email, Country: origin },
    OrderItems: items,
  }] };
}

export function jiehang(credentials, fetcher) {
  async function call(method, payload = {}) {
    const body = JSON.stringify({ Verify: { Clientid: credentials.clientId, Token: credentials.token }, ...payload });
    const { result, rejected } = await postJson("jiehang", credentials.apiBaseUrl + "?method=" + method, body, credentials, fetcher);
    if (result.statusCode !== "success") throw rejected();
    return { result, rejected };
  }
  const byBill = (shipment) => ({ OrderType: "1", CorpBillidDatas: [{ CorpBillid: shipment.live.corpBillid }] });
  async function single(method, payload, expected) {
    const { result, rejected } = await call(method, payload);
    const rows = result.returnDatas;
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.statusCode !== "success") throw rejected();
    const row = rows[0];
    if (!str(row.corpBillid) || (expected.corpBillid && row.corpBillid !== expected.corpBillid) ||
        (row.customerNumber && expected.customerNumber && row.customerNumber !== expected.customerNumber))
      throw fail(422, "杰航未返回匹配的公司单号，请核对后台，勿重复提交。");
    return row;
  }
  return {
    async channels() {
      const { result } = await call("searchStartChannel");
      if (!Array.isArray(result.returnDatas)) throw fail(422, "杰航未返回渠道列表。");
      return result.returnDatas.map((row) => ({ code: str(row.code), name: str(row.cnname || row.enname) }));
    },
    async create(parcel) {
      const row = await single("createOrder", createPayload(parcel), { customerNumber: parcel.customerNumber });
      return { provider: "jiehang", corpBillid: str(row.corpBillid), customerNumber: parcel.customerNumber, tracking: str(row.trackNumber) };
    },
    async routing(shipment) {
      const row = await single("searchOrderTracknumber", { ...byBill(shipment), NumberType: "1" }, shipment.live);
      return { tracking: str(row.trackNumber) };
    },
    async trace({ tracking }) {
      const { result } = await call("searchTrack", { Datas: [{ TrackNumber: tracking }] });
      const rows = result.returnDatas?.filter((row) => row.trackNumber === tracking && row.statusCode === "success");
      if (rows?.length !== 1) throw fail(422, "杰航轨迹单号不匹配。");
      return { lastMile: str(rows[0].track?.transBillid),
        scans: (rows[0].items || []).map((item) => ({ time: item.dateTime, location: item.location, text: item.info })) };
    },
    async label(shipment) {
      const papers = (await call("searchPrintPaper", { ChannelCode: shipment.channel })).result.returnDatas;
      const supported = Array.isArray(papers) && papers.filter((row) => str(row.paperCode));
      if (!supported?.length) throw fail(422, "杰航未返回该渠道可用的面单纸张。");
      const size = shipment.labelSettings?.paper || "100×150mm";
      const pattern = size === "A4" ? /a4/i : size === "100×100mm" ? /100\D+100|10\D+10\b/ : /100\D+150|10\D+15\b/;
      const paper = supported.find((row) => pattern.test(row.paperCode + " " + row.paperName)) || supported[0];
      const { result } = await call("printOrderLabel", { ...byBill(shipment), NumberType: "1", PrintPaper: paper.paperCode, PrintContent: "1" });
      if (str(result.notExistsCorpbillid).includes(shipment.live.corpBillid)) throw fail(422, "杰航未找到此公司单号。");
      return officialLabel("jiehang", result.url, fetcher);
    },
    async cancel(shipment) {
      await single("deleteOrder", { ...byBill(shipment), ProcessingType: "2" }, shipment.live);
    },
  };
}
