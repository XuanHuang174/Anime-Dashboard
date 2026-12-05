from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [('recommendations', '0027_recommendationanime_recommendation_eligible')]
    operations = [
        migrations.CreateModel(name='SeasonCalendarSnapshot', fields=[
            ('id', models.CharField(primary_key=True, max_length=64, serialize=False)),
            ('observed_at', models.DateTimeField()), ('raw_sha256', models.CharField(max_length=64)),
            ('entries', models.JSONField(default=list)), ('diagnostics', models.JSONField(default=dict)),
            ('policy', models.CharField(max_length=64))]),
        migrations.CreateModel(name='SeasonCalendarState', fields=[
            ('id', models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False, serialize=False)),
            ('revision', models.PositiveBigIntegerField(default=0)),
            ('current', models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, to='recommendations.seasoncalendarsnapshot'))],
            options={'constraints':[models.CheckConstraint(condition=models.Q(id=1),name='season_calendar_single_state')]})]
