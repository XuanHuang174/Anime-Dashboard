from django.db import migrations,models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies=[('recommendations','0028_season_calendar')]
    operations=[
        migrations.CreateModel(name='RankingSnapshot',fields=[
            ('id',models.CharField(primary_key=True,max_length=64,serialize=False)),
            ('source_at',models.DateTimeField()),('computed_at',models.DateTimeField()),('payload',models.JSONField())]),
        migrations.CreateModel(name='RankingState',fields=[
            ('id',models.PositiveSmallIntegerField(primary_key=True,default=1,editable=False,serialize=False)),
            ('revision',models.PositiveBigIntegerField(default=0)),
            ('current',models.ForeignKey(null=True,on_delete=django.db.models.deletion.PROTECT,to='recommendations.rankingsnapshot'))],
            options={'constraints':[models.CheckConstraint(condition=models.Q(id=1),name='ranking_single_state')]})]
