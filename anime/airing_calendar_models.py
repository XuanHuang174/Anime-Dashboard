"""Opt-in episode calendars, separate from all-day private watch plans."""
import uuid
from django.conf import settings
from django.db import models
from django.utils import timezone


class AiringCalendarSubscription(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    namespace = models.UUIDField(default=uuid.uuid4, editable=False)
    state = models.CharField(max_length=8, default='revoked')
    scope = models.CharField(max_length=8, default='watching')
    selected = models.JSONField(default=list)
    reminder = models.SmallIntegerField(default=-1)
    revision = models.PositiveIntegerField(default=0)
    fingerprint = models.CharField(max_length=64, default='')
    token_hash = models.CharField(max_length=64, unique=True, null=True, editable=False)
    changed_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(state__in=('active','paused','revoked')), name='aircal_state'),
            models.CheckConstraint(condition=models.Q(scope__in=('watching','active','selected')), name='aircal_scope'),
            models.CheckConstraint(condition=models.Q(reminder__in=(-1,0,5,15,30)), name='aircal_reminder'),
        ]


class AiringCalendarEvent(models.Model):
    subscription = models.ForeignKey(AiringCalendarSubscription, on_delete=models.CASCADE, related_name='events')
    bangumi_id = models.PositiveIntegerField()
    episode = models.PositiveIntegerField()
    start = models.DateTimeField()
    end = models.DateTimeField()
    title = models.CharField(max_length=200, default='')
    channel = models.CharField(max_length=200, default='')
    source_url = models.CharField(max_length=500, default='')
    state = models.CharField(max_length=10, default='confirmed')
    changed_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [models.UniqueConstraint(fields=('subscription','bangumi_id','episode'), name='aircal_episode'),
                       models.CheckConstraint(condition=models.Q(state__in=('confirmed','tentative','cancelled')), name='aircal_event_state')]


class AiringCalendarOperation(models.Model):
    subscription = models.ForeignKey(AiringCalendarSubscription, on_delete=models.CASCADE, related_name='operations')
    operation_id = models.UUIDField()
    request_hash = models.CharField(max_length=64)

    class Meta:
        constraints = [models.UniqueConstraint(fields=('subscription','operation_id'), name='aircal_operation')]
