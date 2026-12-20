import http.server, socketserver, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
with socketserver.TCPServer(("127.0.0.1", 8888), http.server.SimpleHTTPRequestHandler) as s:
    print("Serving on http://127.0.0.1:8888/")
    s.serve_forever()
