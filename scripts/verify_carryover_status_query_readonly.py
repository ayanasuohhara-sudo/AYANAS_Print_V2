#!/usr/bin/env python3
"""Read-only kintone screen and record checks. Never saves."""
import json
import sys
import time
import urllib.request

sys.path.insert(0, "/home/ubuntu/.local/lib/python3.12/site-packages")
import websocket

CDP = "http://127.0.0.1:9222"


def http_json(path, method="GET"):
    req = urllib.request.Request(CDP + path, method=method)
    with urllib.request.urlopen(req, timeout=30) as res:
        raw = res.read().decode()
        try:
            return json.loads(raw or "null")
        except Exception:
            return raw


class Page:
    def __init__(self, url):
        self.meta = http_json("/json/new?" + urllib.request.quote(url, safe=""), "PUT")
        self.ws = websocket.create_connection(self.meta["webSocketDebuggerUrl"], timeout=40)
        self.nid = 0
        self.dialogs = []
        self.errors = []
        self.call("Page.enable")
        self.call("Runtime.enable")

    def call(self, method, params=None, timeout=40):
        self.nid += 1
        msg_id = self.nid
        self.ws.settimeout(timeout)
        self.ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("method") == "Page.javascriptDialogOpening":
                self.dialogs.append(msg.get("params", {}).get("message"))
                self.nid += 1
                self.ws.send(json.dumps({
                    "id": self.nid,
                    "method": "Page.handleJavaScriptDialog",
                    "params": {"accept": True},
                }))
                continue
            if msg.get("method") == "Runtime.exceptionThrown":
                detail = msg.get("params", {}).get("exceptionDetails", {})
                self.errors.append(str((detail.get("exception") or {}).get("description") or detail.get("text"))[:300])
                continue
            if msg.get("id") == msg_id:
                if msg.get("error"):
                    raise RuntimeError(json.dumps(msg["error"]))
                return msg.get("result")

    def eval(self, expression, await_promise=False, timeout=40):
        result = self.call(
            "Runtime.evaluate",
            {"expression": expression, "awaitPromise": await_promise, "returnByValue": True},
            timeout=timeout,
        )
        if result.get("exceptionDetails"):
            raise RuntimeError(json.dumps(result["exceptionDetails"])[:1500])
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


def snapshot(page):
    return page.eval(
        r"""
(async () => {
  const api = (p,m,b) => kintone.api(kintone.api.url(p,true), m, b);
  const inv = {};
  for (const no of ['2610-006','2610-025']) {
    const res = await api('/k/v1/records.json','GET',{app:35, query:'invoice_no = "'+no+'"'});
    const r = res.records[0];
    inv[no] = {rev:r.$revision.value, carry:r.carry_over.value, pay:r.payment_amount.value, amount:r.invoice_amount.value, balance:r.balance.value, payStatus:r.payment_status.value, updated:r['更新日時'].value};
  }
  const pay = {};
  for (const no of ['P2610-014','P2610-007']) {
    const res = await api('/k/v1/records.json','GET',{app:21, query:'payment_no = "'+no+'"'});
    const r = res.records[0];
    pay[no] = {rev:r.$revision.value, amount:r.payment_amount.value, updated:r['更新日時'].value, alloc:(r.payment_allocation.value||[]).map(row => ({invoice: row.value.invoice_no.value, amount: row.value.allocation_amount.value}))};
  }
  const apps = {};
  for (const app of [19,21,35]) {
    const settings = await api('/k/v1/app/settings.json','GET',{app});
    apps[app] = settings.revision;
  }
  let billed = null;
  try {
    const res = await api('/k/v1/records.json','GET',{app:35, query:'customer_code = "B003" and invoice_status in ("請求済")', fields:['invoice_no','invoice_status'], totalCount:true});
    billed = {ok:true, total: res.totalCount, nos: res.records.map(r => r.invoice_no.value)};
  } catch (e) {
    billed = {ok:false, error: e && e.message || String(e)};
  }
  let invalid = null;
  try {
    await api('/k/v1/records.json','GET',{app:35, query:'invoice_status in ("請求済","確定") limit 1', fields:['$id']});
    invalid = {ok:true};
  } catch (e) {
    invalid = {ok:false, error: e && e.message || String(e)};
  }
  return {inv, pay, apps, billed, invalid, label: null};
})()
""",
        await_promise=True,
        timeout=60,
    )


def open_screen(url, wait_record):
    page = Page(url)
    try:
        ready = False
        for _ in range(30):
            time.sleep(0.4)
            try:
                state = page.eval(
                    "({hasK: typeof kintone!=='undefined' && !!kintone.api, record: !!(typeof kintone!=='undefined' && kintone.app && kintone.app.record && kintone.app.record.get && kintone.app.record.get())})"
                )
            except Exception:
                continue
            if state and state.get("hasK") and (state.get("record") or not wait_record):
                ready = True
                break
        time.sleep(2.5)
        page.eval("1+1")
        info = page.eval(
            """(() => {
              const rec = (kintone.app && kintone.app.record && kintone.app.record.get) ? kintone.app.record.get() : null;
              const r = rec && rec.record;
              return {
                href: location.href,
                title: document.title,
                payVer: window.PaymentCreateV2 && PaymentCreateV2.VERSION,
                hasErrorText: /画面の初期表示に失敗|does not exist in the/.test(document.body && document.body.innerText || ''),
                paymentNo: r && r.payment_no && r.payment_no.value,
                customer: r && r.customer_code && r.customer_code.value,
                amount: r && r.payment_amount && r.payment_amount.value,
                rev: r && r.$revision && r.$revision.value
              };
            })()"""
        )
        return {"ready": ready, "dialogs": page.dialogs, "errors": page.errors, "info": info}
    finally:
        page.close()


def main():
    portal = Page("https://o5nppg7kb4ly.cybozu.com/k/#/portal")
    try:
        for _ in range(25):
            time.sleep(0.3)
            if portal.eval("typeof kintone!=='undefined' && !!kintone.api"):
                break
        before = snapshot(portal)
    finally:
        portal.close()

    screens = {
        "newPayment": open_screen("https://o5nppg7kb4ly.cybozu.com/k/21/edit", True),
        "existingEdit": open_screen("https://o5nppg7kb4ly.cybozu.com/k/21/show#record=30&mode=edit", True),
        "p2610014Edit": open_screen("https://o5nppg7kb4ly.cybozu.com/k/21/show#record=39&mode=edit", True),
    }

    portal = Page("https://o5nppg7kb4ly.cybozu.com/k/#/portal")
    try:
        for _ in range(25):
            time.sleep(0.3)
            if portal.eval("typeof kintone!=='undefined' && !!kintone.api"):
                break
        after = snapshot(portal)
    finally:
        portal.close()

    result = {"before": before, "screens": screens, "after": after}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    failures = []
    for name, screen in screens.items():
        if not screen.get("ready"):
            failures.append(name + " not ready")
        if screen.get("dialogs"):
            failures.append(name + " dialog: " + " | ".join(screen["dialogs"]))
        if (screen.get("info") or {}).get("hasErrorText"):
            failures.append(name + " error text on screen")
        if name == "p2610014Edit":
            info = screen.get("info") or {}
            if info.get("paymentNo") != "P2610-014" or str(info.get("amount")) not in ("30800", "30,800"):
                failures.append("P2610-014 edit did not show the saved payment")
    if before["inv"] != after["inv"] or before["pay"] != after["pay"] or before["apps"] != after["apps"]:
        failures.append("saved values or revisions changed")
    if not before["billed"]["ok"]:
        failures.append("billed status search failed")
    if failures:
        print("FAILURES", json.dumps(failures, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
