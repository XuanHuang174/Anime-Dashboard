from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('recommendations', '0026_catalog_source_observations')]
    operations = [migrations.AddField(model_name='recommendationanime', name='recommendation_eligible',
        field=models.BooleanField(default=True, editable=False, db_index=True))]
