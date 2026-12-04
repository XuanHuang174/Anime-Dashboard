"""Refresh existing public creator profiles from a verified archive, no images/HTTP."""
from collections import Counter
from datetime import datetime
import json
import hashlib
from pathlib import Path
import zipfile
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction, DatabaseError
from django.db.models.functions import MD5
from django.utils import timezone
from recommendations.catalog_refresh import digest
from recommendations.creator_models import CreatorProfile
from recommendations.creator_profiles import normalize
from recommendations.credits_aliases import parse_names
from recommendations.management.commands.refresh_catalog_archive import verify_archive, target_id
from recommendations.source_pipeline import artifact_writer
from recommendations.quality_readonly import readonly_snapshot

FIELDS = ('person_type','name','aliases','careers','biography','source_reference','source_at','source_digest','revision')


def fingerprint(row):
    values={key: str(row[key]) if key == 'source_at' else row[key] for key in FIELDS if key!='biography'}
    values['biography_hash']=row.get('biography_hash') or hashlib.md5(row['biography'].encode()).hexdigest()
    return digest(values)


class Command(BaseCommand):
    help = 'Refresh existing creator metadata from pinned archive. Preview --plan; apply the same --apply-plan. Keeps hosted images, follows and read state.'

    def add_arguments(self, parser):
        parser.add_argument('--archive',type=Path,required=True)
        parser.add_argument('--sha256',required=True)
        mode=parser.add_mutually_exclusive_group(required=True)
        mode.add_argument('--plan',type=Path)
        mode.add_argument('--apply-plan',type=Path)
        parser.add_argument('--expected-plan')
        parser.add_argument('--backup',type=Path)
        parser.add_argument('--receipt',type=Path)

    def handle(self,*args,**options):
        try:
            at=verify_archive(options['archive'],options['sha256'])
            if options['plan']:
                if options['plan'].exists(): raise ValueError('Use a new plan path.')
                current={}; last=0
                while True:
                    with readonly_snapshot(timeout_ms=120000):
                        rows=list(CreatorProfile.objects.filter(person_id__gt=last).order_by('person_id').annotate(biography_hash=MD5('biography'))
                            .values('person_id','image_source_url','biography_hash',*[f for f in FIELDS if f!='biography'])[:500])
                    if not rows: break
                    current.update({r['person_id']:r for r in rows});last=rows[-1]['person_id']
                    self.stdout.write(f'Read creator profiles: {len(current)}');self.stdout.flush()
                entries=[]; counts=Counter()
                with zipfile.ZipFile(options['archive']) as archive, archive.open('person.jsonlines') as source:
                    for line in source:
                        if len(line)>2*1024**2: raise ValueError('Oversized person record.')
                        raw=json.loads(line); old=current.get(raw.get('id'))
                        if not old: continue
                        if old['source_at']>=at: counts['newer_or_same_source']+=1;continue
                        if old['person_type']!=raw.get('type'): counts['identity_review_required']+=1;continue
                        try:
                            names=parse_names(raw['name'],raw.get('infobox',''))
                            metadata={'id':raw['id'],'type':raw['type'],'name':raw['name'],'career':raw.get('career',[]),
                                'aliases':names['names'] if names['status']=='observed' else old['aliases'],
                                'summary':raw.get('summary') or '', 'image_url':old['image_source_url']}
                            values,url=normalize(metadata,at)
                            values.pop('person_id')
                            if not raw.get('summary'): values.pop('biography')
                            bio_hash=hashlib.md5(values['biography'].encode()).hexdigest() if 'biography' in values else old['biography_hash']
                            values['source_digest']=digest([{k:v for k,v in values.items() if k!='source_at'},bio_hash,url])
                            changed=any(values[key]!=old[key] for key in ('name','aliases','careers')) or bio_hash!=old['biography_hash']
                            values['revision']=old['revision']+int(changed)
                            values['source_at']=at.isoformat()
                            entries.append({'person_id':raw['id'],'before':fingerprint(old),'values':values})
                            counts['metadata_changed' if changed else 'source_revalidated']+=1
                        except (ValueError,KeyError,TypeError): counts['metadata_review_required']+=1
                body={'version':'creators.archive-refresh.v1','archive_sha256':options['sha256'],'target':target_id(),'entries':entries,'counts':dict(counts)}
                body['fingerprint']=digest(body)
                with artifact_writer(options['plan']) as output: json.dump(body,output,ensure_ascii=False,default=str)
                self.stdout.write(json.dumps({'fingerprint':body['fingerprint'],'counts':body['counts']}));return
            plan=json.loads(options['apply_plan'].read_text(encoding='utf-8'))
            if (plan.get('version')!='creators.archive-refresh.v1' or plan.get('target')!=target_id() or plan.get('archive_sha256')!=options['sha256']
                or digest({k:v for k,v in plan.items() if k!='fingerprint'})!=options['expected_plan']):
                raise ValueError('Plan, archive or target changed.')
            if not options['backup'] or not options['receipt'] or options['backup'].exists() or options['receipt'].exists():
                raise ValueError('Use new backup and receipt paths.')
            receipt={'plan':options['expected_plan'],'changed':0,'replayed':0,'complete':False}
            with options['backup'].open('x',encoding='utf-8') as backup:
                try:
                    for offset in range(0,len(plan['entries']),100):
                        selected=plan['entries'][offset:offset+100]
                        with transaction.atomic():
                            rows={r.person_id:r for r in CreatorProfile.objects.select_for_update().filter(person_id__in=[e['person_id'] for e in selected])}
                            pending=[]
                            for entry in selected:
                                row=rows[entry['person_id']]; values={**entry['values'],'source_at':datetime.fromisoformat(entry['values']['source_at'])}
                                if set(values) not in (set(FIELDS),set(FIELDS)-{'biography'}) or values['source_at']!=at or values['person_type']!=row.person_type:
                                    raise ValueError('Invalid creator source fields.')
                                if all(getattr(row,k)==v for k,v in values.items()): receipt['replayed']+=1;continue
                                before={key:getattr(row,key) for key in FIELDS}
                                if fingerprint(before)!=entry['before'] or row.source_at>at: raise ValueError('Creator profile changed since preview.')
                                backup.write(json.dumps({'person_id':row.person_id,**before},ensure_ascii=False,default=str)+'\n')
                                for key,value in values.items(): setattr(row,key,value)
                                pending.append(row)
                            backup.flush()
                            import os
                            os.fsync(backup.fileno())
                            CreatorProfile.objects.bulk_update(pending,FIELDS,batch_size=100)
                        receipt['changed']+=len(pending)
                        self.stdout.write(json.dumps({'offset':offset,'changed':len(pending)}));self.stdout.flush()
                    receipt['complete']=True
                finally:
                    with artifact_writer(options['receipt']) as output:json.dump(receipt,output)
        except (ValueError,OSError,KeyError,DatabaseError,zipfile.BadZipFile) as exc:
            raise CommandError(f'Creator refresh stopped ({type(exc).__name__}); committed rows remain resumable.') from None
