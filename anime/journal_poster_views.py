from rest_framework.response import Response
from rest_framework.exceptions import ValidationError
from .import_plan_views import PrivateImportView
from . import journal_posters as posters


class JournalPosterCollectionView(PrivateImportView):
    http_method_names=('get','post','head','options')

    def get(self,request):
        if set(request.query_params)-{'page'} or len(request.query_params.getlist('page'))>1:raise ValidationError('海报分页无效。')
        try:
            page=int(request.query_params.get('page',1))
            if not 1<=page<=10000:raise ValueError()
        except ValueError:raise ValidationError('海报分页无效。') from None
        return Response(posters.summary(request.user,page))

    def post(self,request):
        if request.query_params:raise ValidationError('海报补存不接受筛选参数。')
        return Response(posters.repair(request.user,request.data))


class JournalPosterPreviewView(PrivateImportView):
    http_method_names=('get','head','options')

    def get(self,request):
        if request.query_params:raise ValidationError('海报检查不接受筛选参数。')
        return Response(posters.repair_preview(request.user))


class JournalPosterRunView(PrivateImportView):
    http_method_names=('post','options')

    def post(self,request,job_id):
        if request.query_params or request.data:raise ValidationError('海报任务不接受来源地址或其他字段。')
        return Response(posters.run(request.user,job_id))
