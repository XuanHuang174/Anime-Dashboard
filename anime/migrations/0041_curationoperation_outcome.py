from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('anime', '0040_journalposterjob')]
    operations = [migrations.AddField(model_name='curationoperation', name='outcome', field=models.JSONField(default=dict, db_default={}))]
