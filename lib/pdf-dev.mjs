import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export async function extractLocally(request, response) {
  return runPython(request, response, "pdf_extract", "PDF", 220_000);
}

export async function enhanceLocally(request, response) {
  return runPython(request, response, "image_enhance", "图片", 130_000);
}

async function runPython(request, response, script, label, timeoutMs) {
  const send = (status, data) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(data));
  };
  if (request.method !== "POST") return send(405, { error: `请使用 POST 上传${label}。` });
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 3 * 1024 * 1024) return send(413, { error: `${label}不能超过 3 MB。` });
    chunks.push(chunk);
  }
  const child = spawn(process.env.PYTHON_BIN || "python3", [fileURLToPath(new URL(`../api/${script}.py`, import.meta.url))],
    { stdio: ["pipe", "pipe", "pipe"], env: process.env });
  const result = await new Promise((resolve) => {
    let output = "", settled = false;
    const finish = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    const timer = setTimeout(() => { child.kill(); finish({ status: 504, data: { error: `${label}处理超时，请稍后重试。` } }); }, timeoutMs);
    child.on("error", () => finish({ status: 503, data: { error: "无法启动 Python，请检查 PYTHON_BIN 和解析依赖。" } }));
    child.stdout.on("data", (data) => {
      output += data;
      if (output.length > 4_500_000) { child.kill(); finish({ status: 413, data: { error: `${label}处理结果过大。` } }); }
    });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.on("close", () => {
      try { finish(JSON.parse(output)); }
      catch { finish({ status: 500, data: { error: "Python 提取服务未正常完成。" } }); }
    });
    child.stdin.end(JSON.stringify({ headers: request.headers, data: Buffer.concat(chunks).toString("base64") }));
  });
  send(result.status, result.data);
}
