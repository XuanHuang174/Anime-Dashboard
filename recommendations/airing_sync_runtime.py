"""Environment validation shared by CLI and the isolated Vercel entrypoint."""
import os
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


def run_configured_tick():
    from .airing_sync import Synchronizer
    if os.environ.get('AIRING_SYNC_ENABLED') != '1':
        return {'action':'disabled'}
    expected = os.environ.get('AIRING_SYNC_EXPECTED_TARGET','')
    return Synchronizer(configured_store(),expected_target=expected).tick()
