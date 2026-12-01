from django.db import migrations,models


class Migration(migrations.Migration):
    dependencies=[('recommendations','0022_creator_avatar_batches')]
    operations=[migrations.AddField(model_name='creatoravataritem',name='retry_round',
        field=models.PositiveIntegerField(default=0,db_default=0))]
