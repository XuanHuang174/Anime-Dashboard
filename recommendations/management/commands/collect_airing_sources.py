import json
import os
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from recommendations.airing_sources import collect, stamp, validate_bundle, SourceClient
from recommendations.source_pipeline import artifact_writer


class Command(BaseCommand):
    help = 'Download bounded public F1 sources into a new pinned local bundle; never writes the database.'

    def add_arguments(self, parser):
        parser.add_argument('--start', required=True, help='ISO instant including timezone')
        parser.add_argument('--end', required=True)
        parser.add_argument('--output', type=Path, required=True)
        parser.add_argument('--previous', type=Path, help='Optional recent baseline for incremental updates, same window')

    def handle(self, *args, **opts):
        lock = None
        try:
            if opts['output'].exists():
                raise ValueError('Use a new output path; the previous successful bundle is retained')
            opts['output'].parent.mkdir(parents=True,exist_ok=True)
            lock_path=opts['output'].parent/'.collect-airing.lock'
            lock=lock_path.open('x',encoding='utf-8');lock.write(str(os.getpid()));lock.flush()
            previous = None
            if opts['previous']:
                if opts['previous'].stat().st_size > 64*1024**2:
                    raise ValueError('Baseline bundle exceeds bound')
                previous = validate_bundle(json.loads(opts['previous'].read_text(encoding='utf-8')))
            self.stdout.write('Collecting public sources serially; no database writes.'); self.stdout.flush()
            def save_raw(index, raw):
                path=opts['output'].with_name(opts['output'].stem+'-raw')/f'{index:03d}.bin'
                with artifact_writer(path,binary=True) as out:out.write(raw)
            bundle = collect(stamp(opts['start']), stamp(opts['end']), previous=previous, client=SourceClient(raw_sink=save_raw))
            with artifact_writer(opts['output']) as output:
                json.dump(bundle, output, ensure_ascii=False)
            self.stdout.write(json.dumps({'bundle':bundle['id'], 'programmes':len(bundle['programmes']),
                'titles':len(bundle['titles']), 'invalid':len(bundle['invalid_programmes']), 'requests':len(bundle['receipts'])}))
        except Exception as exc:
            # Requests errors can contain proxy details. Keep operational errors bounded.
            message = str(exc) if isinstance(exc, (ValueError, OSError)) else type(exc).__name__
            raise CommandError('Source collection stopped; previous data retained: '+message) from None
        finally:
            if lock is not None:
                lock.close();lock_path.unlink()
