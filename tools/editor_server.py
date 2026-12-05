# hello map editor — the little server inside the exe. it serves the game
# folder, accepts maps from the editor, and opens the editor for you.
# close the window to stop.

import http.server
import json
import os
import re
import sys
import threading
import webbrowser

PORT = 8727
ROOT = os.path.dirname(os.path.abspath(sys.argv[0]))


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()

    def do_POST(self):
        if self.path.startswith('/save'):
            length = int(self.headers.get('Content-Length', 0))
            try:
                data = json.loads(self.rfile.read(length))
                if data.get('format') not in (None, 'mapdat'):
                    raise ValueError('not a mapdat')
                name = re.sub(r'[^a-zA-Z0-9 _-]+', '', str(data.get('name', 'untitled'))) or 'untitled'
                data['format'] = 'mapdat'
                data['version'] = 1
                data['name'] = name
                os.makedirs(os.path.join(ROOT, 'maps'), exist_ok=True)
                with open(os.path.join(ROOT, 'maps', name + '.mapdat'), 'w', encoding='utf-8') as f:
                    json.dump(data, f, indent=2)
                os.makedirs(os.path.join(ROOT, 'assets'), exist_ok=True)
                with open(os.path.join(ROOT, 'assets', 'map.mapdat'), 'w', encoding='utf-8') as f:
                    json.dump(data, f, indent=2)
                body = b'ok'
                self.send_response(200)
            except Exception as exc:
                body = str(exc).encode()
                self.send_response(500)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, *args):
        pass


def main():
    server = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    url = 'http://localhost:%d/editor.html' % PORT
    print('hello map editor')
    print('  editor: %s' % url)
    print('  folder: %s' % ROOT)
    print('close this window when you are done.')
    threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    server.serve_forever()


if __name__ == '__main__':
    main()
