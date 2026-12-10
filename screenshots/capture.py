import base64, json, time, urllib.request
from websocket import create_connection

BASE = 'http://127.0.0.1:8950/apexgp/'
CDP = 'http://127.0.0.1:9359/json/list'
OUT = '/home/mark/Games/ApexGP/screenshots/'


def pages():
    return json.load(urllib.request.urlopen(CDP, timeout=5))


class Page:
    def __init__(self):
        candidates = [p for p in pages() if p['type'] == 'page']
        if not candidates:
            raise RuntimeError('no CDP page')
        self.ws = create_connection(candidates[0]['webSocketDebuggerUrl'], timeout=20)
        self.n = 0

    def call(self, method, params=None):
        self.n += 1
        self.ws.send(json.dumps({'id': self.n, 'method': method, 'params': params or {}}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get('id') == self.n:
                if 'error' in msg:
                    raise RuntimeError(msg['error'])
                return msg.get('result', {})

    def ev(self, expr):
        result = self.call('Runtime.evaluate', {
            'expression': expr, 'returnByValue': True, 'awaitPromise': True,
        })
        if result.get('exceptionDetails'):
            raise RuntimeError(result['exceptionDetails'])
        return result['result'].get('value')

    def shot(self, name):
        data = self.call('Page.captureScreenshot', {'format': 'png'})['data']
        with open(OUT + name, 'wb') as handle:
            handle.write(base64.b64decode(data))
        print('captured', name, flush=True)


def wait_for(page, expr, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        if page.ev(expr):
            return True
        time.sleep(0.15)
    return False


def main():
    page = Page()
    page.call('Page.enable')
    page.call('Runtime.enable')
    page.call('Emulation.setDeviceMetricsOverride', {
        'width': 1200, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False,
    })
    page.call('Page.navigate', {'url': BASE})
    if not wait_for(page, "document.getElementById('btn-play') !== null"):
        raise RuntimeError('title screen did not load')
    time.sleep(0.9)
    page.shot('title.png')

    page.ev("document.getElementById('btn-play').click()")
    if not wait_for(page, "document.getElementById('banner').classList.contains('hidden')", 12):
        raise RuntimeError('countdown never ended')
    page.ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))")
    time.sleep(4.4)
    page.ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))")
    time.sleep(0.35)
    page.ev("window.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowRight',bubbles:true}))")
    time.sleep(1.1)
    status = page.ev("""(() => ({
      lap: document.getElementById('hud-lap').textContent,
      pos: document.getElementById('hud-pos').textContent,
      time: document.getElementById('hud-time').textContent,
      best: document.getElementById('hud-bestlap').textContent,
      speed: document.getElementById('hud-speed').textContent
    }))()""")
    print('hud:', status, flush=True)
    page.shot('mid-race.png')
    page.ev("window.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowUp',bubbles:true}))")
    page.ws.close()


main()
