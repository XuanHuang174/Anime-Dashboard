from datetime import datetime,timezone
import json
from pathlib import Path
import tempfile
import threading
from unittest.mock import patch
from urllib.request import urlopen,Request
from urllib.error import HTTPError
from django.test import SimpleTestCase
from recommendations.creator_avatar_progress import ProgressStore,progress_server
from recommendations.management.commands.creator_avatar_local import supervise


class AvatarProgressTests(SimpleTestCase):
    def setUp(self):
        self.path=Path(tempfile.mktemp(prefix='avatar-progress-',suffix='.json'))
        self.addCleanup(lambda:self.path.unlink(missing_ok=True))
        self.store=ProgressStore(self.path,'synthetic-batch');self.store.update()

    def test_snapshots_are_atomic_and_preserve_only_matching_batch_baseline(self):
        self.store.update(baseline={'hosted':100,'total':1000},task={'counts':{'saved':20}})
        self.assertEqual(json.loads(self.path.read_text())['task']['counts']['saved'],20)
        self.assertFalse(self.path.with_suffix('.json.tmp').exists())
        self.assertEqual(ProgressStore(self.path,'synthetic-batch').read()['baseline']['hosted'],100)
        self.assertNotIn('baseline',ProgressStore(self.path,'different-batch').read())

    def test_server_is_loopback_readonly_and_does_not_serve_arbitrary_files(self):
        # Pick a free loopback port, then construct the strict Host check server.
        import socket
        with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
        server=progress_server(self.store,port)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            self.assertEqual(server.server_address[0],'127.0.0.1')
            base=f'http://127.0.0.1:{port}'
            with urlopen(base+'/progress.json') as response:
                self.assertEqual(response.headers['Cache-Control'],'no-store')
                self.assertEqual(json.load(response)['batch_id'],'synthetic-batch')
            with urlopen(base+'/') as response:
                self.assertIn('connect-src',response.headers['Content-Security-Policy'])
                self.assertNotIn('AVATAR_SCRIPT_NONCE',response.read().decode())
            for path in ('/.env','/../../manage.py'):
                with self.assertRaises(HTTPError) as error:urlopen(base+path)
                self.assertEqual(error.exception.code,404)
            with self.assertRaises(HTTPError) as error:urlopen(Request(base+'/progress.json',headers={'Host':'external.example'}))
            self.assertEqual(error.exception.code,403)
            with self.assertRaises(HTTPError):urlopen(Request(base+'/progress.json',data=b'{}',method='POST'))
        finally:server.shutdown();server.server_close();thread.join()

    def test_snapshot_disk_failure_does_not_interrupt_the_background_task(self):
        with patch('recommendations.creator_avatar_progress.os.replace',side_effect=PermissionError('locked')):
            self.store.update(worker_status='running')
        self.assertEqual(self.store.read()['worker_status'],'running')
        self.assertEqual(self.store.read()['snapshot_error'],'PermissionError')
        self.store.update(worker_status='complete')
        self.assertNotIn('snapshot_error',self.store.read())

    def test_supervisor_stops_after_complete_without_starting_another_scope(self):
        task={'scope':'visible','counts':{},'total':2}
        final={**task,'status':'complete','counts':{'saved':1,'no_image':1}}
        with patch('recommendations.management.commands.creator_avatar_local.status',return_value=task),patch('recommendations.management.commands.creator_avatar_local.AvatarArchive'),patch('recommendations.management.commands.creator_avatar_local.coverage',return_value={'hosted':0,'no_image':0,'not_found':0,'total':2}),patch('recommendations.management.commands.creator_avatar_local.run',return_value=final) as runner:
            supervise('synthetic-batch','archive.zip',self.store)
        self.assertEqual(runner.call_count,1)
        self.assertEqual(self.store.read()['worker_status'],'complete')

    def test_supervisor_rejects_archive_scope_and_sanitizes_errors(self):
        with patch('recommendations.management.commands.creator_avatar_local.status',return_value={'scope':'archive'}),patch('recommendations.management.commands.creator_avatar_local.run') as runner:
            supervise('synthetic-batch','archive.zip',self.store)
        runner.assert_not_called();self.assertEqual(self.store.read()['error'],'ValueError')

    def test_waiting_checkpoint_is_resumed_and_baseline_does_not_double_count(self):
        self.store.update(baseline={'hosted':100,'total':1000})
        task={'scope':'visible','counts':{'saved':20},'total':100}
        paused={**task,'status':'paused','next_retry_at':datetime.now(timezone.utc).isoformat()}
        final={**task,'status':'complete'}
        def no_wait(seconds):
            # Move monotonic time past the supervisor wait without a real sleep.
            ticks[0]+=seconds+1
        ticks=[0]
        with patch('recommendations.management.commands.creator_avatar_local.status',return_value=task),patch('recommendations.management.commands.creator_avatar_local.AvatarArchive'),patch('recommendations.management.commands.creator_avatar_local.coverage',return_value={'hosted':120,'total':1000}),patch('recommendations.management.commands.creator_avatar_local.run',side_effect=[paused,final]) as runner,patch('recommendations.management.commands.creator_avatar_local.time.monotonic',side_effect=lambda:ticks[0]),patch('recommendations.management.commands.creator_avatar_local.time.sleep',side_effect=no_wait):
            supervise('synthetic-batch','archive.zip',self.store)
        self.assertEqual(runner.call_count,2)
        self.assertEqual(self.store.read()['baseline']['hosted'],100)
