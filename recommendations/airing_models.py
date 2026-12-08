"""Published public episode observations, separate from private calendars."""
from django.db import models


class AiringSnapshot(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    observed_at = models.DateTimeField()
    body = models.JSONField()
    previous = models.ForeignKey('self', null=True, on_delete=models.PROTECT, related_name='+')
    changes = models.JSONField(default=dict)


class AiringState(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    current = models.ForeignKey(AiringSnapshot, null=True, on_delete=models.PROTECT)
    revision = models.PositiveBigIntegerField(default=0)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(id=1), name='airing_single_state')]


class AiringSyncState(models.Model):
    """One public-source job, with a fenced lease across short serverless runs."""
    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    checkpoint = models.JSONField(default=dict)
    lease = models.CharField(max_length=32, blank=True)
    lease_until = models.DateTimeField(null=True)
    last_slot = models.DateTimeField(null=True)
    last_attempt_at = models.DateTimeField(null=True)
    last_success_at = models.DateTimeField(null=True)
    last_observed_at = models.DateTimeField(null=True)
    last_bundle = models.JSONField(default=dict)
    retry_at = models.DateTimeField(null=True)
    status = models.CharField(max_length=24, default='idle')
    error_code = models.CharField(max_length=64, blank=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(id=1), name='airing_sync_single_state')]
