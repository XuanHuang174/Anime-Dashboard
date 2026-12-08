"""Public-source timing only. Does not initialize Django or connect to a DB.

Full and delta bundles are written to a NEW caller-selected ignored directory.
The delta probe must be invoked separately with --previous, at least 15 minutes
after its full baseline. Never repeatedly hit the upstream for benchmarking.
"""
import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
import time
from zoneinfo import ZoneInfo

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
# The collector and digest are independent of Django and its database settings.
from recommendations.airing_sources import collect, SourceClient, validate_bundle, stamp
from recommendations.source_pipeline import artifact_writer


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--previous',type=Path)
    options = parser.parse_args()
    workspace = Path(__file__).resolve().parents[1]
    target = options.output.resolve()
    if not target.is_relative_to(workspace/'.tools') or target.exists():
        parser.error('Use a new output file within .tools')
    now = datetime.now(timezone.utc)
    previous = validate_bundle(json.loads(options.previous.read_text(encoding='utf-8'))) if options.previous else None
    if previous:
        if not timedelta(minutes=15) <= now-stamp(previous['observed_at']) <= timedelta(days=2):
            parser.error('Wait at least 15 minutes; baseline must be within two days')
        window = list(map(stamp,previous['window']))
    else:
        monday = now.astimezone(ZoneInfo('Asia/Tokyo')).replace(hour=0,minute=0,second=0,microsecond=0)
        monday -= timedelta(days=monday.weekday())
        window = [monday-timedelta(days=7),monday+timedelta(days=28)]
    start = time.monotonic()
    client = SourceClient(deadline=start+180)
    try:
        bundle = collect(*window,previous=previous,observed_at=now,client=client)
        with artifact_writer(target) as out:
            json.dump(bundle,out,ensure_ascii=False)
        print(json.dumps({'mode':bundle['mode'],'seconds':round(time.monotonic()-start,3),
            'requests':len(bundle['receipts']),'programmes':len(bundle['programmes']),
            'titles':len(bundle['titles']),'bytes':target.stat().st_size}))
    except Exception as exc:
        response = getattr(exc,'response',None)
        print(json.dumps({'error':type(exc).__name__,'http_status':getattr(response,'status_code',None),
            'seconds':round(time.monotonic()-start,3),'completed_requests':len(client.receipts)}))
        return 1
    finally:
        client.session.close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
