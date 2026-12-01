"""Loopback-only progress UI. HTTP reads a snapshot, never queries business data."""
from datetime import datetime,timezone
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import threading


class ProgressStore:
    def __init__(self,path,batch_id):
        self.path=Path(path);self.lock=threading.RLock()
        previous={}
        try:
            value=json.loads(self.path.read_text(encoding='utf-8'))
            if value.get('batch_id')==str(batch_id):previous=value
        except (OSError,ValueError):pass
        self.data={**previous,'batch_id':str(batch_id),'worker_status':'preparing','pid':os.getpid()}

    def read(self):
        with self.lock:return json.loads(json.dumps(self.data))

    def update(self,**patch):
        with self.lock:
            self.data.update(patch,updated_at=datetime.now(timezone.utc).isoformat())
            self.data.pop('snapshot_error',None)
            try:
                self.path.parent.mkdir(parents=True,exist_ok=True)
                temporary=self.path.with_suffix(self.path.suffix+'.tmp')
                temporary.write_text(json.dumps(self.data,ensure_ascii=False,indent=2),encoding='utf-8')
                os.replace(temporary,self.path)
            except OSError as error:
                # Snapshot IO is optional; the durable database task must continue.
                self.data['snapshot_error']=type(error).__name__


def progress_server(store,port):
    template=Path(__file__).with_name('creator_avatar_progress.html').read_text(encoding='utf-8')
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.headers.get('Host') not in (f'127.0.0.1:{port}',f'localhost:{port}'):
                self.send_error(403);return
            if self.path=='/progress.json':
                body=json.dumps(store.read(),ensure_ascii=False).encode();kind='application/json'
            elif self.path=='/':
                nonce=secrets.token_urlsafe(24)
                body=template.replace('AVATAR_SCRIPT_NONCE',nonce).encode();kind='text/html'
            elif self.path=='/favicon.ico':
                self.send_response(204);self.end_headers();return
            else:self.send_error(404);return
            self.send_response(200)
            self.send_header('Content-Type',kind+'; charset=utf-8')
            self.send_header('Content-Length',str(len(body)))
            self.send_header('Cache-Control','no-store')
            self.send_header('X-Content-Type-Options','nosniff')
            policy=f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" if kind=='text/html' else "default-src 'none'"
            self.send_header('Content-Security-Policy',policy)
            self.end_headers();self.wfile.write(body)
        def log_message(self,*args):pass
    return ThreadingHTTPServer(('127.0.0.1',port),Handler)
