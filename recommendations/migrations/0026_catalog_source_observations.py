from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('recommendations', '0025_recommendationanime_collection_count_and_more')]
    operations = [
        migrations.AddField(model_name='recommendationanime', name='public_source_tags', field=models.CharField(max_length=4000, null=True, blank=True, default=None, editable=False)),
        migrations.AddField(model_name='recommendationanime', name='source_observations', field=models.JSONField(default=dict, blank=True, editable=False)),
    ]
