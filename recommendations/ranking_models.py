"""Immutable public ranking observations, independent of private journals."""
from django.db import models


class RankingSnapshot(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    source_at = models.DateTimeField()
    computed_at = models.DateTimeField()
    payload = models.JSONField()


class RankingState(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    current = models.ForeignKey(RankingSnapshot, null=True, on_delete=models.PROTECT)
    revision = models.PositiveBigIntegerField(default=0)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(id=1), name='ranking_single_state')]
