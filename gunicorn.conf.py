# Gunicorn discovers this file by default. Keep subscription bearer URLs out of
# application access logs, including request lines and Referer atoms.
logger_class = 'anime.calendar_gunicorn.CalendarSafeLogger'
