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
