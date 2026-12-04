"""Pinned create-only public admission; recommendation admission stays closed."""
import hashlib
import json
from pathlib import Path
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from recommendations.models import RecommendationAnime
from recommendations.source_pipeline import subject_rows, normalize_subject, artifact_writer
from recommendations.ingestion import normalize_row
from recommendations.catalog_refresh import TRACKED_FIELDS, digest, field_digest
from recommendations.discovery_fields import discovery_fields
from recommendations.discovery_metadata import projections
from recommendations.management.commands.refresh_catalog_archive import verify_archive, target_id
from recommendations.quality_readonly import readonly_snapshot


def values_for(raw, at, sha):
    normalized = normalize_subject(raw)
    identity, values = normalize_row(normalized)
    values['public_source_tags'] = values.pop('tags', '')
    values['tags'] = ''
    values['recommendation_eligible'] = False
    values['source_cover_url'] = values.get('cover_url', '')
    if values.get('nsfw') is not False:
        values['cover_url'] = ''
    values['source_observations'] = {key: {'at':at.isoformat(), 'hash':field_digest(key,value), 'source':sha}
        for key,value in values.items() if key in TRACKED_FIELDS and key != 'tags'}
    obj = RecommendationAnime(bangumi_id=identity, **values)
    obj.full_clean(validate_unique=False, validate_constraints=False)
    return {'bangumi_id':identity, **values}


class Command(BaseCommand):
    help = 'Create only the pinned archive-minus-baseline set; never modify existing works/private records.'

    def add_arguments(self, parser):
        parser.add_argument('--archive', type=Path, required=True)
        parser.add_argument('--sha256', required=True)
        parser.add_argument('--baseline-catalog', type=Path, required=True)
        parser.add_argument('--baseline-sha256', required=True)
        parser.add_argument('--expected-count', type=int, required=True)
        mode = parser.add_mutually_exclusive_group(required=True)
        mode.add_argument('--plan', type=Path)
        mode.add_argument('--apply-plan', type=Path)
        parser.add_argument('--expected-plan')
        parser.add_argument('--receipt', type=Path)

    def handle(self, *args, **options):
        try:
            at = verify_archive(options['archive'], options['sha256'])
            baseline = options['baseline_catalog']
            with baseline.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != options['baseline_sha256']:
                    raise ValueError('Baseline checksum mismatch.')
            ids = [json.loads(line)['bangumi_id'] for line in baseline.read_text(encoding='utf-8').splitlines()]
            if len(set(ids)) != len(ids) or not ids or any(type(i) is not int or i <= 0 for i in ids):
                raise ValueError('Invalid baseline identities.')
            baseline_ids = set(ids); rows=[]; seen=set()
            with subject_rows(options['archive']) as source:
                for _, raw in source:
                    if not isinstance(raw,dict) or raw.get('type') != 2: continue
                    identity=raw.get('id')
                    if type(identity) is not int or identity <= 0 or identity in seen:
                        raise ValueError('Invalid or duplicate archive identity.')
                    seen.add(identity)
                    if identity not in baseline_ids: rows.append(values_for(raw,at,options['sha256']))
            rows.sort(key=lambda r:r['bangumi_id'])
            if not 1 <= len(rows) == options['expected_count'] <= 5000:
                raise ValueError('Candidate count differs from the approved set.')
            body={'contract':'catalog-admission.c1.v1','target':target_id(),'archive':options['sha256'],
                  'baseline':options['baseline_sha256'],'rows':rows}
            fingerprint=digest(body)
            if options['plan']:
                with readonly_snapshot():
                    collisions=list(RecommendationAnime.objects.filter(bangumi_id__in=[r['bangumi_id'] for r in rows]).values_list('bangumi_id',flat=True))
                if collisions: raise ValueError('New admission already exists; use the original plan for verified replay.')
                with artifact_writer(options['plan']) as output: json.dump({**body,'fingerprint':fingerprint},output,ensure_ascii=False)
                self.stdout.write(json.dumps({'new_count':len(rows),'plan':fingerprint,'recommendation_admitted':0}));return
            prior=json.loads(options['apply_plan'].read_text(encoding='utf-8'))
            if not options['receipt'] or prior != {**body,'fingerprint':fingerprint} or options['expected_plan'] != fingerprint:
                raise ValueError('Archive, baseline, target or plan changed.')
            if options['receipt'].exists(): raise ValueError('Use a new receipt path.')
            created=0; replayed=0
            # Global source-state lock serializes operators; unique IDs also
            # reject races with normal ingestion. All 455 are one transaction.
            from recommendations.credits_models import CreditsState
            with transaction.atomic():
                CreditsState.objects.get_or_create(pk=1)
                CreditsState.objects.select_for_update().get(pk=1)
                existing={r.bangumi_id:r for r in RecommendationAnime.objects.select_for_update().filter(bangumi_id__in=[r['bangumi_id'] for r in rows])}
                pending=[]
                for row in rows:
                    old=existing.get(row['bangumi_id'])
                    if old:
                        if any(getattr(old,key) != value for key,value in row.items()):
                            raise ValueError('Existing candidate differs; refusing to overwrite.')
                        replayed+=1
                    else:
                        obj=RecommendationAnime(**row)
                        for key,value in {**discovery_fields(obj.season,obj.status_type,obj.public_source_tags),**projections(obj)}.items():setattr(obj,key,value)
                        pending.append(obj)
                RecommendationAnime.objects.bulk_create(pending,batch_size=100)
                created=len(pending)
            with artifact_writer(options['receipt']) as output:
                json.dump({'complete':True,'plan':fingerprint,'created':created,'verified_replayed':replayed,'recommendation_admitted':0},output)
            self.stdout.write(json.dumps({'created':created,'verified_replayed':replayed,'complete':True}))
        except (ValueError,OSError,KeyError,TypeError) as error:
            raise CommandError(str(error)) from None
