import logging
import re

_FEED = re.compile(r'((?:watch-plans|airing)/calendar/feed/)[A-Za-z0-9_-]+')


def redact_calendar_url(text):
    return _FEED.sub(r'\1<redacted>', text)


class CalendarSecretFilter(logging.Filter):
    def filter(self, record):
        record.msg, record.args = redact_calendar_url(record.getMessage()), ()
        return True
