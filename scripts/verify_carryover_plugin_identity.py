#!/usr/bin/env python3
"""Read-only plugin identity check.

Does not count the text AYANAS Invoice. Confirms plugin id, Version, and the
SHA-256 of every DESKTOP_JS file actually loaded on the App35 record screen.
If the admin screen does not show the expected Version, reload and read again.
"""
import hashlib
import json
import sys
import time
import urllib.request

sys.path.insert(0, "/home/ubuntu/.local/lib/python3.12/site-packages")
import websocket

CDP = "http://127.0.0.1:9222"
INVOICE_ID = "oilbcfacoejfgdpooplfcjegjodgljmc"
PRINT_ID = "pblhdbfbejjlplejiiihlnabolagcfhh"
OLD_INVOICE_ID = "oajlgmmcihjikhogpnjkmpmckdblbipm"


def http_json(path, method="GET"):
    req = urllib.request.Request(CDP + path, method=method)
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.loads(res.read().decode() or "null")


class Page:
    def __init__(self, url):
        self.meta = http_json("/json/new?" + urllib.request.quote(url, safe=""), "PUT")
        self.ws = websocket.create_connection(self.meta["webSocketDebuggerUrl"], timeout=90)
        self.nid = 0
        self.call("Runtime.enable")
        self.call("Page.enable")

    def call(self, method, params=None, timeout=90):
        self.nid += 1
        msg_id = self.nid
        self.ws.settimeout(timeout)
        self.ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == msg_id:
                if msg.get("error"):
                    raise RuntimeError(json.dumps(msg["error"]))
                return msg.get("result")

    def eval(self, expression, await_promise=False, timeout=90):
        result = self.call(
            "Runtime.evaluate",
            {"expression": expression, "awaitPromise": await_promise, "returnByValue": True},
            timeout=timeout,
        )
        if result.get("exceptionDetails"):
            raise RuntimeError(json.dumps(result["exceptionDetails"])[:2000])
        return result.get("result", {}).get("value")

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass
        try:
            http_json("/json/close/" + self.meta["id"])
        except Exception:
            pass


ADMIN_READ = """(() => {
  const text = document.body && document.body.innerText || '';
  const blocks = [];
  const re = /AYANAS (Invoice|Print)\\nVersion: (\\d+)\\nAllowed apps\\n\\t\\n([^\\n]+)/g;
  let m;
  while ((m = re.exec(text))) {
    blocks.push({name: m[1], version: m[2], description: m[3]});
  }
  return {
    href: location.href,
    blocks,
    ready: blocks.length > 0,
    invoiceVersions: blocks.filter(b => b.name === 'Invoice').map(b => b.version),
    printVersions: blocks.filter(b => b.name === 'Print').map(b => b.version)
  };
})()"""


def read_admin_versions(page, reload):
    page.call("Page.navigate", {"url": "https://o5nppg7kb4ly.cybozu.com/k/admin/system/plugin/"})
    if reload:
        page.call("Page.reload", {"ignoreCache": True})
    last = None
    for _ in range(30):
        time.sleep(0.4)
        last = page.eval(ADMIN_READ)
        if last and last.get("ready"):
            return last
    raise RuntimeError("plugin admin versions not readable: " + json.dumps(last, ensure_ascii=False))


def confirm_versions(page, expect_invoice, expect_print):
    seen = read_admin_versions(page, reload=True)
    ok = (
        str(expect_invoice) in seen.get("invoiceVersions", [])
        and seen.get("printVersions") == [str(expect_print)]
    )
    if not ok:
        seen = read_admin_versions(page, reload=True)
        ok = (
            str(expect_invoice) in seen.get("invoiceVersions", [])
            and seen.get("printVersions") == [str(expect_print)]
        )
    if not ok:
        raise RuntimeError("plugin version mismatch after reload: " + json.dumps(seen, ensure_ascii=False))
    seen["reloaded"] = True
    return seen


def loaded_files(page, plugin_id):
    scripts = page.eval(
        """(() => Array.from(document.scripts).map(s => s.src).filter(src => src.includes(%s)))()"""
        % json.dumps(plugin_id)
    )
    ids = []
    for src in scripts or []:
        if "contentId=" in src and "DESKTOP_JS" in src:
            ids.append(src.split("contentId=")[1].split("&")[0])
    found = []
    for content_id in ids:
        info = page.eval(
            """
(async () => {
  const res = await fetch('/k/api/plugin/content/download.do?pluginId=%s&type=DESKTOP_JS&contentId=%s', {credentials:'include'});
  const buf = await res.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  const sha = Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2,'0')).join('');
  const text = new TextDecoder().decode(buf);
  const title = (text.match(/\\* ([A-Za-z0-9_./-]+\\.js)/) || [])[1] || '';
  return {status: res.status, sha, bytes: buf.byteLength, title, head: text.slice(0, 120)};
})()
"""
            % (plugin_id, content_id),
            await_promise=True,
        )
        found.append({
            "contentId": content_id,
            "sha": info.get("sha"),
            "bytes": info.get("bytes"),
            "title": info.get("title"),
            "status": info.get("status"),
        })
    if not found:
        raise RuntimeError("no loaded DESKTOP_JS for " + plugin_id)
    return found


def main():
    expect_invoice = sys.argv[1] if len(sys.argv) > 1 else "725"
    expect_print = sys.argv[2] if len(sys.argv) > 2 else "163"
    expect_invoice_calc = sys.argv[3] if len(sys.argv) > 3 else ""
    expect_print_record = sys.argv[4] if len(sys.argv) > 4 else ""

    admin = Page("https://o5nppg7kb4ly.cybozu.com/k/admin/system/plugin/")
    try:
        versions = confirm_versions(admin, expect_invoice, expect_print)
    finally:
        admin.close()

    app = Page("https://o5nppg7kb4ly.cybozu.com/k/35/show#record=172")
    try:
        for _ in range(30):
            time.sleep(0.4)
            if app.eval("typeof kintone !== 'undefined' && !!kintone.api && !!(kintone.app.record && kintone.app.record.get && kintone.app.record.get())"):
                break
        time.sleep(1.5)
        plugins = app.eval(
            """
(async () => {
  const api = (p,m,b) => kintone.api(kintone.api.url(p,true), m, b);
  const out = {};
  for (const appId of [19, 35]) {
    out[appId] = (await api('/k/v1/app/plugins.json','GET',{app: appId})).plugins;
  }
  return out;
})()
""",
            await_promise=True,
        )
        for app_id, items in plugins.items():
            enabled = {item["id"]: item["enabled"] for item in items}
            if not enabled.get(INVOICE_ID) or not enabled.get(PRINT_ID):
                raise RuntimeError("plugin id mismatch on app " + str(app_id) + ": " + json.dumps(items, ensure_ascii=False))
            if enabled.get(OLD_INVOICE_ID):
                raise RuntimeError("old invoice plugin is enabled on app " + str(app_id))
        invoice_files = loaded_files(app, INVOICE_ID)
        print_files = loaded_files(app, PRINT_ID)
        invoice_calc = [item for item in invoice_files if item.get("title") == "invoice_calc.js" or "invoice_calc.js" in (item.get("title") or "")]
        if not invoice_calc:
            invoice_calc = [item for item in invoice_files if item["sha"] == expect_invoice_calc] if expect_invoice_calc else []
        print_record = [item for item in print_files if item.get("title") == "record.js"]
        if expect_invoice_calc and (not invoice_calc or invoice_calc[0]["sha"] != expect_invoice_calc):
            raise RuntimeError("invoice_calc hash mismatch: " + json.dumps(invoice_calc or invoice_files, ensure_ascii=False))
        if expect_print_record and (not print_record or print_record[0]["sha"] != expect_print_record):
            # title regex may miss; fall back to hash presence
            if not any(item["sha"] == expect_print_record for item in print_files):
                raise RuntimeError("print record hash mismatch: " + json.dumps(print_files, ensure_ascii=False))
        print(json.dumps({
            "versions": versions,
            "pluginIds": {"invoice": INVOICE_ID, "print": PRINT_ID, "oldInvoice": OLD_INVOICE_ID},
            "plugins": plugins,
            "invoiceFiles": invoice_files,
            "printFiles": print_files,
        }, ensure_ascii=False, indent=2))
    finally:
        app.close()


if __name__ == "__main__":
    main()
