"""
The static server for the E2E tests (playwright.config.js):
`python3 -m http.server` with a longer listen queue.

socketserver keeps 5 connections waiting by default. The home page asks
for about 60 ES modules at once, and the E2E tests run several pages side
by side, so the queue overflowed and a module failed with
ERR_SOCKET_NOT_CONNECTED. A feature that imports it then never started
(the palette, for one), which made unrelated tests flaky at random (#525).
Everything else is the standard library's server.

Usage: python3 scripts/serve-static.py [port]  (serves the current folder)
"""

import contextlib
import socket
import socketserver
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class Server(ThreadingHTTPServer):
    address_family = socket.AF_INET6
    request_queue_size = 128

    def server_bind(self):
        # Like `python3 -m http.server`: answer on IPv4 and IPv6, so
        # "localhost" works either way
        with contextlib.suppress(Exception):
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        # Not HTTPServer's: it looks up the machine's name, which took 35 s on a
        # Mac whose DNS didn't answer, and Playwright waits 30
        socketserver.TCPServer.server_bind(self)
        self.server_name = "localhost"
        self.server_port = self.server_address[1]

    def handle_error(self, request, client_address):
        # A test that closes its page mid-response leaves a broken pipe:
        # not an error worth a traceback
        error = sys.exc_info()[1]
        if isinstance(error, (BrokenPipeError, ConnectionResetError)):
            return
        super().handle_error(request, client_address)


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    with Server(("::", port), SimpleHTTPRequestHandler) as httpd:
        # Local only: a preview server, never exposed
        print(f"Serving on http://localhost:{port}/", flush=True)  # NOSONAR
        httpd.serve_forever()


if __name__ == "__main__":
    main()
