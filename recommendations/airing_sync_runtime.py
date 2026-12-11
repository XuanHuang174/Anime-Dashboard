"""Environment validation shared by CLI and the isolated Vercel entrypoint."""
import os
import time
from urllib.parse import urlsplit


def configured_store():
    from .airing_sync_storage import ArtifactStore
    names = ['ENDPOINT','BUCKET','ACCESS_KEY_ID','SECRET_ACCESS_KEY']
    values = {name:os.environ.get('AIRING_SYNC_STORAGE_'+name,'').strip() for name in names}
    if not all(values.values()):
        raise ValueError('Explicit private airing artifact storage is required')
    endpoint = urlsplit(values['ENDPOINT'])
    if endpoint.scheme != 'https' or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment:
        raise ValueError('Airing artifact storage requires a clean HTTPS endpoint')
    return ArtifactStore(endpoint=values['ENDPOINT'],bucket=values['BUCKET'],
        access_key=values['ACCESS_KEY_ID'],secret_key=values['SECRET_ACCESS_KEY'])


def run_configured_tick(*, initialize=None, force=False):
    deadline = time.monotonic()+260
    if os.environ.get('AIRING_SYNC_ENABLED') != '1':
        return {'action':'disabled'}
    expected = os.environ.get('AIRING_SYNC_EXPECTED_TARGET','')
    from .airing_sync_gate import WakeupGate
    store = configured_store()
    gate = WakeupGate(store, expected)
    if not gate.acquire(force=force):
        return gate.skipped()
    if initialize:
        initialize()
    remaining = min(220, deadline-time.monotonic()-30)
    if remaining < 70:
        # The running hint already allows recovery after seven minutes. Do not
        # start database work when storage/setup consumed this invocation.
        return {'action':'checkpointed','status':'running','phase':'pending','database_accessed':False}
    from .airing_sync import Synchronizer
    result = Synchronizer(store, expected_target=expected).tick(drain=True,invocation_budget=remaining)
    if not gate.finish(result):
        return {**result, 'action':'hint_changed', 'database_accessed':True}
    return {**result, 'database_accessed':True}


def cached_status():
    """Cheap monitor, explicitly a cached hint rather than a DB readiness audit."""
    from datetime import datetime, timedelta, timezone
    from .airing_sync_gate import WakeupGate, instant
    gate = WakeupGate(configured_store(), os.environ.get('AIRING_SYNC_EXPECTED_TARGET',''))
    gate.load()
    result = gate.skipped()
    observed = result.get('observed_at')
    fresh = bool(observed and -timedelta(minutes=5) <= datetime.now(timezone.utc)-instant(observed) <= timedelta(hours=24))
    result.update(ready=fresh and result.get('status') != 'needs_review',
                  source_status='fresh' if fresh else 'stale' if observed else 'missing')
    return result
