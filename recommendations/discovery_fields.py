"""Pure B1 projections. Never infer topics/rating from names or private text."""
import re
from datetime import date
from .taxonomy import canonical_tag

FIELDS = ('discovery_year', 'discovery_month', 'discovery_type', 'discovery_topics')
TYPES = ('TV', 'OVA', '剧场版', 'WEB', '短片', '动态漫画')


def discovery_fields(season, kind, tags):
    year = month = 0
    match = re.fullmatch(r'([1-9]\d{3})(?:-(0?[1-9]|1[0-2])(?:-(0?[1-9]|[12]\d|3[01]))?)?', (season or '').strip())
    if match:
        try:
            if match[3]:
                date(int(match[1]), int(match[2]), int(match[3]))
            year, month = int(match[1]), int(match[2] or 0)
        except ValueError:
            pass
    kind = (kind or '').strip()
    normalized_type = {'MOVIE': '剧场版', 'THEATRICAL': '剧场版', 'WEB': 'WEB', 'TV': 'TV', 'OVA': 'OVA'}.get(kind.upper(), kind)
    topics = sorted({tag for value in re.split('[,，]', tags or '') if (tag := canonical_tag(value))})
    return dict(zip(FIELDS, (year, month, normalized_type if normalized_type in TYPES else '',
                            '|' + '|'.join(topics) + '|' if topics else '')))
