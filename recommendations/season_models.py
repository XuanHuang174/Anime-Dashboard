"""Public weekday observations only: no user, episode or guessed time fields."""
from django.db import models


class SeasonCalendarSnapshot(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    observed_at = models.DateTimeField()
    raw_sha256 = models.CharField(max_length=64)
    entries = models.JSONField(default=list)
    diagnostics = models.JSONField(default=dict)
    policy = models.CharField(max_length=64)


class SeasonCalendarState(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    current = models.ForeignKey(SeasonCalendarSnapshot, null=True, on_delete=models.PROTECT)
    revision = models.PositiveBigIntegerField(default=0)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(id=1), name='season_calendar_single_state')]
