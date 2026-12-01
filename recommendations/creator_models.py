"""Stable public identities and independent, owner-only creator follows."""
from django.conf import settings
from django.db import models
from django.utils import timezone
import uuid


class CreatorProfile(models.Model):
    person_id = models.PositiveIntegerField(primary_key=True)
    person_type = models.PositiveSmallIntegerField()
    name = models.CharField(max_length=500)
    aliases = models.JSONField(default=list)
    careers = models.JSONField(default=list)
    biography = models.TextField(blank=True)
    image_name = models.CharField(max_length=500, blank=True)
    image_source_url = models.URLField(max_length=1000, blank=True)
    source_reference = models.URLField(max_length=500)
    source_at = models.DateTimeField()
    source_digest = models.CharField(max_length=64)
    revision = models.PositiveBigIntegerField(default=1)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(person_id__gt=0, person_id__lte=2147483647), name='creator_profile_id'),
            models.CheckConstraint(condition=models.Q(person_type__in=(1, 2)), name='creator_profile_type'),
        ]


class CreatorProfileFetch(models.Model):
    """Operator queue: no private notes or upstream response payloads."""
    person_id = models.PositiveIntegerField(primary_key=True)
    status = models.CharField(max_length=12, default='pending')
    attempts = models.PositiveIntegerField(default=0)
    retry_at = models.DateTimeField(null=True)
    updated_at = models.DateTimeField(auto_now=True)


class CreatorAvatarBatch(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    archive_name = models.CharField(max_length=80)
    archive_sha256 = models.CharField(max_length=64)
    source_at = models.DateTimeField()
    scope = models.CharField(max_length=12)
    total = models.PositiveIntegerField()
    status = models.CharField(max_length=12, default='planned')
    lease_token = models.UUIDField(null=True)
    lease_until = models.DateTimeField(null=True)
    elapsed_ms = models.PositiveBigIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True)


class CreatorAvatarItem(models.Model):
    batch = models.ForeignKey(CreatorAvatarBatch, on_delete=models.CASCADE, related_name='items')
    person_id = models.PositiveIntegerField()
    position = models.PositiveIntegerField()
    status = models.CharField(max_length=12, default='pending')
    attempts = models.PositiveIntegerField(default=0)
    retry_round = models.PositiveIntegerField(default=0, db_default=0)
    retry_at = models.DateTimeField(null=True)
    error_code = models.CharField(max_length=64, blank=True)
    duration_ms = models.PositiveBigIntegerField(default=0)
    downloaded_bytes = models.PositiveBigIntegerField(default=0)
    uploaded_bytes = models.PositiveBigIntegerField(default=0)

    class Meta:
        ordering = ('position',)
        constraints = [models.UniqueConstraint(fields=('batch','person_id'),name='creator_avatar_batch_person')]
        indexes = [models.Index(fields=('batch','status','retry_at'),name='creator_avatar_ready')]


class CreatorFollowState(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True)
    revision = models.PositiveBigIntegerField(default=0)


class CreatorFollow(models.Model):
    # Deliberately no FK to mutable public profiles or immutable Credits snapshots.
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='creator_follows')
    kind = models.CharField(max_length=12, choices=(('voice_actor', '声优'), ('studio', '动画制作公司')))
    person_id = models.PositiveIntegerField()
    note = models.TextField(blank=True, max_length=2000)
    pinned = models.BooleanField(default=False)
    activity_after = models.PositiveBigIntegerField(default=0, db_default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ('-pinned', '-created_at', '-pk')
        constraints = [
            models.UniqueConstraint(fields=('user', 'kind', 'person_id'), name='creator_follow_once'),
            models.CheckConstraint(condition=models.Q(kind__in=('voice_actor', 'studio')), name='creator_follow_kind'),
            models.CheckConstraint(condition=models.Q(person_id__gt=0, person_id__lte=2147483647), name='creator_follow_id'),
        ]


class CreatorWorkPublication(models.Model):
    kind = models.CharField(max_length=12)
    person_id = models.PositiveIntegerField()
    bangumi_id = models.PositiveIntegerField()
    observation = models.ForeignKey('CreditsObservation', on_delete=models.PROTECT)
    published_at = models.DateTimeField(default=timezone.now)
    baseline = models.BooleanField(default=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=('kind', 'person_id', 'bangumi_id'), name='creator_publication_once'),
            models.CheckConstraint(condition=models.Q(kind__in=('voice_actor', 'studio')), name='creator_publication_kind'),
            models.CheckConstraint(condition=models.Q(person_id__gt=0, person_id__lte=2147483647, bangumi_id__gt=0, bangumi_id__lte=2147483647), name='creator_publication_ids'),
        ]
        indexes = [models.Index(fields=('kind', 'person_id', 'id'), name='creator_publication_person_idx'),
                   models.Index(fields=('-published_at', '-id'), name='creator_publication_time_idx')]


class CreatorActivityState(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True)
    revision = models.PositiveBigIntegerField(default=0)
    notifications_enabled = models.BooleanField(default=False)
    notification_after = models.PositiveBigIntegerField(default=0)
    notification = models.OneToOneField('anime.UserNotification', null=True, on_delete=models.SET_NULL, related_name='+')


class CreatorActivityRead(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    publication = models.ForeignKey(CreatorWorkPublication, on_delete=models.CASCADE)
    read_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [models.UniqueConstraint(fields=('user', 'publication'), name='creator_activity_read_once')]
