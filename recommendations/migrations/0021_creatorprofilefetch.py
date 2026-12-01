from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('recommendations', '0020_creator_activity_baseline')]
    operations = [migrations.CreateModel(name='CreatorProfileFetch', fields=[
        ('person_id', models.PositiveIntegerField(primary_key=True, serialize=False)),
        ('status', models.CharField(default='pending', max_length=12)),
        ('attempts', models.PositiveIntegerField(default=0)),
        ('retry_at', models.DateTimeField(null=True)),
        ('updated_at', models.DateTimeField(auto_now=True)),
    ])]
