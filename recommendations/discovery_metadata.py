"""Source-backed discovery metadata; missing observations remain unknown."""
import calendar
import re
from datetime import date

VERSION = 1
PROJECTION_FIELDS = ('discovery_release_start', 'discovery_release_end', 'discovery_merit', 'discovery_release_key')
FIELDS = ('rating_count', 'collection_count', 'source_rank', 'source_release',
          'discovery_regions', 'discovery_excluded', 'discovery_metadata_version')
REGIONS = ('日本', '中国大陆', '中国香港', '中国台湾', '美国', '法国', '英国', '韩国')
EXCLUDED = {'广告', 'CM', 'PV', 'MV', '音乐视频', '宣传片', '实验动画', '总集篇'}


def integer(value):
    return value if type(value) is int and 0 <= value <= 2_147_483_647 else None


def distribution_total(value, keys):
    if not isinstance(value, dict) or not all(key in value and integer(value[key]) is not None for key in keys):
        return None
    return integer(sum(value[key] for key in keys))


def release_bounds(value):
    if not isinstance(value, str) or not re.fullmatch(r'[1-9]\d{3}(?:-\d{2}(?:-\d{2})?)?', value):
        return None, None
    try:
        parts = [int(part) for part in value.split('-')]
        year, month = parts[0], parts[1] if len(parts) > 1 else 1
        start = date(year, month, parts[2] if len(parts) > 2 else 1)
        end = start if len(parts) == 3 else date(year, month, calendar.monthrange(year, month)[1]) if len(parts) == 2 else date(year, 12, 31)
        return start, end
    except ValueError:
        return None, None


def source_metadata(row):
    rating = row.get('rating') if isinstance(row.get('rating'), dict) else {}
    count = integer(rating.get('total'))
    if count is None:
        count = distribution_total(row.get('score_details'), tuple(str(n) for n in range(1, 11)))
    favorite = distribution_total(row.get('favorite'), ('wish', 'done', 'doing', 'on_hold', 'dropped'))
    if favorite is None:
        favorite = distribution_total(row.get('collection'), ('wish', 'collect', 'doing', 'on_hold', 'dropped'))
    tags = row.get('meta_tags', [])
    # Only explicit source classifications, never title/synopsis heuristics.
    tags = set(tags) if isinstance(tags, list) and all(isinstance(t, str) for t in tags) else set()
    release = row.get('date', '')
    release = release if release_bounds(release)[0] else ''
    regions = sorted(tags.intersection(REGIONS))
    return dict(zip(FIELDS, (count, favorite, integer(row.get('rank', rating.get('rank'))), release,
                            '|' + '|'.join(regions) + '|' if regions else '', bool(tags & EXCLUDED), VERSION)))


def projections(anime):
    start, end = release_bounds(anime.source_release)
    count = anime.rating_count
    # Fixed transparent prior; this is an internal discovery weight, not a source rating.
    merit = round((count * anime.score + 100 * 7) / (count + 100), 6) if count is not None and count > 0 and anime.score > 0 else 0
    return {'discovery_release_start': start, 'discovery_release_end': end, 'discovery_merit': merit,
            'discovery_release_key': start.toordinal() if start else 0}


def release_state(anime, today):
    if not anime.discovery_release_start:
        return 'unknown'
    if anime.discovery_release_start > today:
        return 'upcoming'
    if anime.discovery_release_end > today:
        return 'uncertain'
    return 'released'
