"""Read the immutable Archive once; persist IDs, never rewrite its ZIP or manifest."""
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import zipfile
from django.utils import timezone as django_timezone
from .credits_aliases import parse_names
from .creator_profiles import normalize
from .creator_models import CreatorProfile, CreatorProfileFetch, CreatorFollow
from .credits_models import CreditsPerson, CreditsAssertion, CreditsHead


class AvatarArchive:
    def __init__(self,path):
        path=Path(path)
        match=re.fullmatch(r'dump-(\d{4}-\d{2}-\d{2}\.\d{6})Z\.zip',path.name)
        if not match or not 0<path.stat().st_size<=2*1024**3:raise ValueError('归档名称或大小无效。')
        manifest=json.loads(path.with_suffix('.manifest.json').read_text(encoding='utf-8-sig'))
        self.name=path.name
        if manifest.get('name')!=self.name:raise ValueError('归档清单名称不匹配。')
        with path.open('rb') as stream:self.sha256=hashlib.file_digest(stream,'sha256').hexdigest()
        if manifest.get('digest')!='sha256:'+self.sha256:raise ValueError('归档校验值不匹配。')
        self.source_at=datetime.strptime(match[1],'%Y-%m-%d.%H%M%S').replace(tzinfo=timezone.utc)
        if self.source_at>django_timezone.now():raise ValueError('归档来源时间不能晚于当前时间。')
        self.people={}
        with zipfile.ZipFile(path) as archive:
            if archive.namelist().count('person.jsonlines')!=1:raise ValueError('人物归档缺失或重复。')
            info=archive.getinfo('person.jsonlines')
            if info.file_size>512*1024**2 or info.flag_bits&1:raise ValueError('人物归档超限或加密。')
            with archive.open(info) as stream:
                for line in iter(lambda:stream.readline(2*1024**2+1),b''):
                    if len(line)>2*1024**2:raise ValueError('人物资料单行超限。')
                    raw=json.loads(line)
                    if raw.get('type') not in (1,2):continue
                    pid=raw.get('id')
                    if type(pid) is not int or not 1<=pid<=2147483647:raise ValueError('人物编号无效。')
                    if pid in self.people:raise ValueError('人物归档编号重复。')
                    self.people[pid]=raw
                    if len(self.people)>200000:raise ValueError('人物数量超过处理上限。')
        with path.open('rb') as stream:
            if hashlib.file_digest(stream,'sha256').hexdigest()!=self.sha256:raise ValueError('归档在读取期间发生变化。')

    def raw(self,pid):
        row=self.people[pid]
        result={key:row[key] for key in ('id','name','type','career')}
        result.update(aliases=parse_names(row['name'],row.get('infobox',''))['names'],summary=row.get('summary',''),image_url='')
        normalize(result,self.source_at)
        return result


def universe(source,scope):
    if scope=='archive':return set(source.people)
    if scope=='database':return set(CreditsPerson.objects.filter(person_type__in=(1,2)).values_list('person_id',flat=True))&source.people.keys()
    if scope!='visible':raise ValueError('补齐范围无效。')
    return set(CreditsAssertion.objects.filter(source_eligible=True,
        observation_id__in=CreditsHead.objects.values('current_id')).values_list('source_person_id',flat=True))&source.people.keys()


def plan(source,scope,limit=None):
    ids=universe(source,scope)
    hosted=set(CreatorProfile.objects.exclude(image_name='').filter(pk__in=ids).values_list('pk',flat=True))
    done=set(CreatorProfileFetch.objects.filter(person_id__in=ids,status__in=('no_image','not_found'),retry_at__gt=django_timezone.now()).values_list('person_id',flat=True))
    followed=set(CreatorFollow.objects.values_list('person_id',flat=True))
    visible=universe(source,'visible')
    selected=sorted(ids-hosted-done,key=lambda pid:(pid not in followed,pid not in visible,pid))
    if limit is not None:selected=selected[:limit]
    return selected,{'scope':scope,'total':len(ids),'hosted':len(hosted),'known_no_image_or_missing':len(done),'remaining':len(ids-hosted-done),'selected':len(selected)}


def coverage(source,scope):
    ids=universe(source,scope)
    hosted=set(CreatorProfile.objects.filter(pk__in=ids).exclude(image_name='').values_list('pk',flat=True))
    jobs=dict(CreatorProfileFetch.objects.filter(person_id__in=ids).values_list('person_id','status'))
    counts=Counter(jobs.get(pid,'pending') for pid in ids-hosted)
    resolved=len(hosted)+counts['no_image']+counts['not_found']
    return {'scope':scope,'total':len(ids),'hosted':len(hosted),'no_image':counts['no_image'],
        'not_found':counts['not_found'],'failed':counts['failed'],'processing':counts['processing'],
        'pending':len(ids)-resolved-counts['failed']-counts['processing'],
        'hosted_percent':round(len(hosted)*100/len(ids),2) if ids else 0,
        'resolved_percent':round(resolved*100/len(ids),2) if ids else 0}
