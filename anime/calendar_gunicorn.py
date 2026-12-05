from gunicorn.glogging import Logger
from .calendar_logging import redact_calendar_url


class CalendarSafeLogger(Logger):
    def atoms(self, resp, req, environ, request_time):
        atoms = super().atoms(resp, req, environ, request_time)
        return {key: redact_calendar_url(value) if isinstance(value, str) else value for key, value in atoms.items()}
