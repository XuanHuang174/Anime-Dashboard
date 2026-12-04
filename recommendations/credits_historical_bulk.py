"""Bounded historical publication with a transaction-local PostgreSQL routine.

No permanent function, no new privileges, no HTTP endpoint and no private tables.
The normal immutable-source contract is also available via credits_store.
"""
import json
from pathlib import Path
import re
from django.db import connection, transaction, DatabaseError
from .credits_aliases import ALIAS_VERSION
from .credits_source import digest,MAX_BATCH,MAX_ROOT_ROWS
from .credits_contract import MAPPING_VERSION,normalize_alias
from .credits_store import CreditsConflict

CREATE_SQL=Path(__file__).with_suffix('.sql').read_text(encoding='utf-8')
CALL_SQL='SELECT pg_temp.b3_credits_historical_v1(%s::jsonb)'
DROP_SQL='DROP FUNCTION pg_temp.b3_credits_historical_v1(jsonb)'
TABLES={f'recommendations_credits{name}' for name in ('state','snapshot','subject','person','character','alias','observation','head','assertion')}
TABLES.add('recommendations_creatorworkpublication')
assert set(re.findall(r'public\.(recommendations_[a-z]+)',CREATE_SQL))==TABLES
assert not re.search(r'\b(SECURITY\s+DEFINER|EXECUTE|DELETE|TRUNCATE)\b',CREATE_SQL,re.I)


def prepare_historical_batch(prepared):
    if digest({k:v for k,v in prepared.items() if k!='fingerprint'})!=prepared.get('fingerprint'):
        raise CreditsConflict('参与关系预检内容已变化。')
    snapshot=prepared['snapshot'];observations=prepared['observations'];roots={r['bangumi_id'] for r in observations}
    if (snapshot['mapping_version']!=MAPPING_VERSION or snapshot['alias_version']!=ALIAS_VERSION or not 1<=len(roots)<=MAX_BATCH
        or len(observations)!=2*len(roots) or len({(r['bangumi_id'],r['kind']) for r in observations})!=len(observations)
        or any(r['kind'] not in ('studio','voice_actor') or len(r['facts'])>MAX_ROOT_ROWS for r in observations)):
        raise CreditsConflict('发布批次超限或观察种类不完整。')
    payload={k:prepared[k] for k in ('snapshot','subjects','persons','characters')}
    payload['observations']=[{k:v for k,v in r.items() if k!='facts'} for r in observations]
    payload['aliases']=[{'person_id':r['person_id'],'pairs':sorted({(name,normalize_alias(r['person_id'],name)['search_key']) for name in r['names']})} for r in prepared['persons']]
    payload['assertions']=[{'bangumi_id':o['bangumi_id'],'kind':o['kind'],'source_person_id':f['person_id'],
        'source_character_id':f.get('character_id',0),'source_code':f.get('source_position',f.get('source_cast_type')),
        'role_type':f.get('role_type'),'source_order':f.get('source_order'),'source_note':f.get('source_episode_note',f.get('source_note','')),
        'source_eligible':f['source_eligible'],'review_reasons':f['review_reasons'],'annotation_warnings':f.get('annotation_warnings',[])}
        for o in observations for f in o['facts']]
    return payload


def publish_historical_batch(prepared):
    if connection.vendor!='postgresql':raise CreditsConflict('批次例程仅支持 PostgreSQL。')
    payload=prepare_historical_batch(prepared)
    try:
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(CREATE_SQL)
            cursor.execute(CALL_SQL,[json.dumps(payload,ensure_ascii=False)])
            result=cursor.fetchone()[0]
            cursor.execute(DROP_SQL)
    except DatabaseError as error:
        if 'CREDITS_' in str(error):
            raise CreditsConflict('同一快照内容冲突或存在更新的来源，拒绝发布。') from error
        raise
    return json.loads(result) if isinstance(result,str) else result
