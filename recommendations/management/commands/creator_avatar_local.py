"""One hidden local process owns the worker and read-only progress server."""
from datetime import datetime,timezone
import json
import threading
import time
from django.core.management.base import BaseCommand,CommandError
from django.db import connections,close_old_connections
from recommendations.creator_avatar_progress import ProgressStore,progress_server
from recommendations.creator_avatar_source import AvatarArchive,coverage
from recommendations.creator_avatar_batches import run,status


def supervise(batch_id,archive,store,workers=3,interval=0.4):
    failures=0
    try:
        task=status(batch_id)
        if task['scope']!='visible':raise ValueError('本地后台任务仅用于当前关联范围。')
        store.update(task=task,workers=workers,api_interval=interval)
        source=AvatarArchive(archive)
        if not store.read().get('baseline'):
            current=coverage(source,'visible');counts=task['counts']
            baseline={**current,'hosted':max(0,current['hosted']-counts.get('saved',0)-counts.get('reused',0)),
                'no_image':max(0,current['no_image']-counts.get('no_image',0)),
                'not_found':max(0,current['not_found']-counts.get('not_found',0))}
            store.update(baseline=baseline)
        while True:
            close_old_connections()
            store.update(worker_status='running',resume_at=None,error=None,coverage_after=None)
            result=run(batch_id,source,workers,interval,progress=lambda task:store.update(task=task,worker_status='running'))
            store.update(task=result)
            if result['status']=='complete':
                store.update(worker_status='complete',coverage_after=coverage(source,'visible'),resume_at=None)
                return
            if result.get('fatal_error'):
                failures+=1
                if failures>=3:
                    store.update(worker_status='failed',error=result['fatal_error']);return
            retry=result.get('next_retry_at')
            seconds=max(15,(datetime.fromisoformat(retry)-datetime.now(timezone.utc)).total_seconds()) if retry else 60
            deadline=time.monotonic()+seconds
            store.update(worker_status='waiting',resume_at=datetime.fromtimestamp(time.time()+seconds,timezone.utc).isoformat(),error=result.get('fatal_error'))
            while time.monotonic()<deadline:
                time.sleep(min(15,max(0,deadline-time.monotonic())))
                store.update(worker_status='waiting')
    except Exception as error:
        # Only error classes are persisted; transport text can contain credentials.
        store.update(worker_status='failed',error=type(error).__name__)
    finally:connections.close_all()


class Command(BaseCommand):
    help='在本机运行当前关联范围任务及只读进度页；关闭浏览器不停止后台采集。'

    def add_arguments(self,parser):
        parser.add_argument('--batch',required=True)
        parser.add_argument('--archive',required=True)
        parser.add_argument('--report',required=True)
        parser.add_argument('--port',type=int,default=8791)
        parser.add_argument('--workers',type=int,default=3)
        parser.add_argument('--api-interval',type=float,default=0.4)

    def handle(self,*args,**options):
        if not 1024<=options['port']<=65535 or not 1<=options['workers']<=4 or not 0.25<=options['api_interval']<=10:
            raise CommandError('端口或任务参数无效。')
        # Bind before starting any writes. An occupied port cannot create a second worker.
        store=ProgressStore(options['report'],options['batch'])
        try:server=progress_server(store,options['port'])
        except OSError as error:raise CommandError('本地进度端口不可用：'+type(error).__name__) from None
        store.update()
        worker=threading.Thread(target=supervise,args=(options['batch'],options['archive'],store,options['workers'],options['api_interval']),daemon=True)
        worker.start()
        self.stdout.write(json.dumps({'url':f"http://127.0.0.1:{options['port']}/",'batch_id':options['batch']},ensure_ascii=False))
        try:server.serve_forever(poll_interval=0.5)
        except KeyboardInterrupt:pass
        finally:server.server_close()
