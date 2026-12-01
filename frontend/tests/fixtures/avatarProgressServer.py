"""Loopback UI fixture. No Django settings, database, Bangumi or cloud storage."""
import json
from pathlib import Path
import sys
import threading
import time
root=Path(__file__).resolve().parents[3];sys.path.insert(0,str(root))
from recommendations.creator_avatar_progress import ProgressStore,progress_server
control=root/'.tools/avatar-progress-qa-control.json'
store=ProgressStore(root/'.tools/avatar-progress-qa-state.json','synthetic-progress')
sample={'worker_status':'running','workers':3,'api_interval':0.4,
        'baseline':{'hosted':571,'no_image':29,'not_found':0,'total':10805},
        'task':{'total':500,'resolved':250,'terminal_failed':0,'counts':{'saved':235,'no_image':15,'pending':247,'running':3},'elapsed_seconds':415,'uploaded_bytes':2300000,'archive':'synthetic-archive.zip','errors':[]}}
control.write_text(json.dumps(sample),encoding='utf-8')
store.update(**sample)
def refresh():
    while True:
        try:store.update(**json.loads(control.read_text(encoding='utf-8')))
        except (OSError,ValueError):pass
        time.sleep(0.25)
threading.Thread(target=refresh,daemon=True).start()
progress_server(store,8792).serve_forever()
