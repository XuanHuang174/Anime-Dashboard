"""Vercel Schedules path target and optional cron-job.org POST endpoint.

Authenticate BEFORE initializing Django. No anonymous database probe, request
parameters, query-string secrets or arbitrary commands. Work finishes inside the
invocation; it is never left on a fire-and-forget background thread.
"""
import hmac
from http.server import BaseHTTPRequestHandler
import json
import os
from urllib.parse import urlsplit


def authorized(headers):
    secret = os.environ.get('CRON_SECRET','')
    supplied = headers.get('Authorization','')
    return len(secret) >= 32 and hmac.compare_digest(supplied.encode(),('Bearer '+secret).encode())


def initialize():
    if os.environ.get('VERCEL_ENV') != 'production':
        raise ValueError('Airing worker runs only in the production environment')
    # Do not inherit the website's settings from a local or unrelated deployment.
    os.environ['DJANGO_SETTINGS_MODULE'] = 'config.airing_sync_settings'
    import django
    django.setup()


def close_connections():
    from django.conf import settings
    if settings.configured:
        from django.db import connections
        connections.close_all()


class handler(BaseHTTPRequestHandler):
    def respond(self, status, body):
        raw = json.dumps(body,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        if not authorized(self.headers):
            return self.respond(401,{'error':'unauthorized'})
        if os.environ.get('AIRING_SYNC_ENABLED') != '1':
            return self.respond(200,{'action':'disabled'})
        try:
            from recommendations.airing_sync_runtime import run_configured_tick
            result = run_configured_tick(initialize=initialize)
            status = 503 if result['action'] in ('retry','needs_review') or result.get('status') == 'needs_review' else 200
            self.respond(status,result)
        except Exception as exc:
            # No exception text: driver/storage errors may embed credentials.
            self.respond(503,{'error':type(exc).__name__})
        finally:
            close_connections()

    def do_GET(self):
        if not authorized(self.headers):
            return self.respond(401,{'error':'unauthorized'})
        try:
            if not urlsplit(self.path).query:
                from recommendations.airing_sync_runtime import cached_status
                result = cached_status()
                return self.respond(200 if result['ready'] else 503, result)
            if urlsplit(self.path).query != 'detail=1':
                return self.respond(400, {'error':'invalid_query'})
            initialize()
            from recommendations.airing_models import AiringSyncState
            from recommendations.airing_sync import snapshot_summary
            from recommendations.airing_schedule import read_schedule
            from recommendations.quality_readonly import readonly_snapshot
            with readonly_snapshot():
                state = AiringSyncState.objects.filter(pk=1).first()
                result = snapshot_summary(state) if state else {'status':'not_started'}
                source = read_schedule(within_snapshot=True)
                result.update(source_status=source['status'],source_observed_at=source.get('observed_at'),
                              ready=source['precise_ready'] and result['status'] != 'needs_review')
            self.respond(200 if result['ready'] else 503,result)
        except Exception as exc:
            self.respond(503,{'error':type(exc).__name__})
        finally:
            close_connections()

    def log_message(self, *args):
        pass
