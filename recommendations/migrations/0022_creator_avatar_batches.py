import uuid
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies=[('recommendations','0021_creatorprofilefetch')]
    operations=[
        migrations.CreateModel(name='CreatorAvatarBatch',fields=[
            ('id',models.UUIDField(primary_key=True,default=uuid.uuid4,editable=False,serialize=False)),
            ('archive_name',models.CharField(max_length=80)),('archive_sha256',models.CharField(max_length=64)),
            ('source_at',models.DateTimeField()),('scope',models.CharField(max_length=12)),
            ('total',models.PositiveIntegerField()),('status',models.CharField(default='planned',max_length=12)),
            ('lease_token',models.UUIDField(null=True)),('lease_until',models.DateTimeField(null=True)),
            ('elapsed_ms',models.PositiveBigIntegerField(default=0)),('created_at',models.DateTimeField(auto_now_add=True)),
            ('finished_at',models.DateTimeField(null=True)),
        ]),
        migrations.CreateModel(name='CreatorAvatarItem',fields=[
            ('id',models.BigAutoField(auto_created=True,primary_key=True,serialize=False,verbose_name='ID')),
            ('person_id',models.PositiveIntegerField()),('position',models.PositiveIntegerField()),
            ('status',models.CharField(default='pending',max_length=12)),('attempts',models.PositiveIntegerField(default=0)),
            ('retry_at',models.DateTimeField(null=True)),('error_code',models.CharField(blank=True,max_length=64)),
            ('duration_ms',models.PositiveBigIntegerField(default=0)),('downloaded_bytes',models.PositiveBigIntegerField(default=0)),
            ('uploaded_bytes',models.PositiveBigIntegerField(default=0)),
            ('batch',models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,related_name='items',to='recommendations.creatoravatarbatch')),
        ],options={'ordering':('position',),'indexes':[models.Index(fields=['batch','status','retry_at'],name='creator_avatar_ready')],
                   'constraints':[models.UniqueConstraint(fields=('batch','person_id'),name='creator_avatar_batch_person')]}),
    ]
