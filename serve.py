#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
音画连线引擎 · 本地静态服务器
—— 相对 python -m http.server 的两点增强：
   1) 任何未知路径（含 /**, /foo/bar）回退到 index.html，不会甩 404；
   2) 端口被占用时自动往后找可用端口。
用法： python serve.py [port]
"""
import os
import sys
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        rel = parsed.path.lstrip('/')
        target = os.path.join(ROOT, *[p for p in rel.split('/') if p])

        ok = False
        if rel:
            if os.path.isfile(target):
                ok = True
            elif os.path.isdir(target) and os.path.isfile(os.path.join(target, 'index.html')):
                ok = True

        if ok:
            return super().do_GET()

        # SPA 式回退：/**、/whatever 一律交给 index.html
        self.path = '/index.html'
        return super().do_GET()

    def log_message(self, fmt, *args):
        sys.stderr.write("  %s - %s\n" % (self.address_string(), fmt % args))


def main():
    start = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
    httpd = None
    port = start
    for port in range(start, start + 20):
        try:
            httpd = ThreadingHTTPServer(('127.0.0.1', port), Handler)
            break
        except OSError:
            continue
    if httpd is None:
        print('端口 %d~%d 全被占用，放弃。' % (start, start + 19))
        return

    url = 'http://127.0.0.1:%d/' % port
    print('=' * 52)
    print('  音画连线引擎 · REPLICA')
    print('  root : %s' % ROOT)
    print('  url  : %s' % url)
    print('  Ctrl+C 停止')
    print('=' * 52)
    try:
        webbrowser.open(url)
    except Exception:
        pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nbye')


if __name__ == '__main__':
    main()
