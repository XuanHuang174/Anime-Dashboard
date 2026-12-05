"""Explicit feedback submission, owner receipts and staff processing. No mail."""
import hashlib
import json
from uuid import UUID
from django.db import DatabaseError, IntegrityError, transaction
from django.utils import timezone
from rest_framework import permissions, serializers
from rest_framework.exceptions import NotFound, ValidationError, APIException
from rest_framework.response import Response
from rest_framework.views import APIView
from .models import SiteFeedback
from .client_identity import client_identity, private_digest
from .throttles import AccountRateThrottle
from recommendations.quality_readonly import readonly_snapshot

VERSION='site-feedback.e3.v1'
MODULES=('general','home','catalog','season','rankings','pick','journal','calendar','featured','universe')
STATUSES=('open','working','resolved','closed')


class FeedbackChanged(APIException):
    status_code=409
    default_detail='反馈或操作内容已变化，请重新核对。'


class FeedbackSubmitThrottle(AccountRateThrottle):
    scope='site_feedback'


class FeedbackSustainedThrottle(AccountRateThrottle):
    scope='site_feedback_hour'


class FeedbackStaffPermission(permissions.BasePermission):
    def has_permission(self,request,view):
        return bool(request.user and request.user.is_authenticated and request.user.is_superuser)


class SubmitSerializer(serializers.Serializer):
    operation_id=serializers.UUIDField()
    category=serializers.ChoiceField(choices=('issue','data','idea'))
    module=serializers.ChoiceField(choices=MODULES)
    bangumi_id=serializers.IntegerField(min_value=1,max_value=2147483647,allow_null=True)
    description=serializers.CharField(min_length=5,max_length=2000,trim_whitespace=True)
    contact=serializers.EmailField(allow_blank=True,max_length=254)
    diagnostics=serializers.JSONField()

    def validate_diagnostics(self,value):
        if value=={}:
            return value
        if (not isinstance(value,dict) or set(value)!={'module','version','viewport'}
            or value['module'] not in MODULES or value['version']!='public-workspace.e3.v1'
            or not isinstance(value['viewport'],list) or len(value['viewport'])!=2
            or any(type(n) is not int or not 96<=n<=10000 for n in value['viewport'])):
            raise ValidationError('诊断信息只接受明确核对的模块、版本和屏幕尺寸。')
        return value

    def validate(self,attrs):
        if attrs['diagnostics'] and attrs['diagnostics']['module']!=attrs['module']:
            raise ValidationError('请重新核对所选模块与诊断预览。')
        if '\x00' in attrs['description']:
            raise ValidationError('描述不能包含空字符。')
        return attrs


def digest(raw):
    return hashlib.sha256(json.dumps(raw,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()


def item(row,staff=False):
    value={'receipt':str(row.receipt),'category':row.category,'module':row.module,'bangumi_id':row.bangumi_id,
        'description':row.description,'contact':row.contact,'diagnostics':row.diagnostics,
        'status':row.status,'public_reply':row.public_reply,'revision':row.revision,
        'created_at':row.created_at.isoformat(),'updated_at':row.updated_at.isoformat()}
    if staff:
        value.update(staff_note=row.staff_note,owner_id=row.user_id)
    return value


class FeedbackView(APIView):
    permission_classes=(permissions.IsAuthenticated,)
    http_method_names=['get','post','head','options']
    guest=False

    def get_throttles(self):
        original=super().get_throttles()
        return original+[FeedbackSubmitThrottle(),FeedbackSustainedThrottle()] if self.request.method=='POST' else original

    def finalize_response(self,request,response,*args,**kwargs):
        response['Cache-Control']='private, no-store, max-age=0'
        response['Vary']='Authorization, Cookie'
        response['Referrer-Policy']='no-referrer'
        response['X-Robots-Tag']='noindex, nofollow'
        return super().finalize_response(request,response,*args,**kwargs)

    def handle_exception(self,exc):
        if isinstance(exc,DatabaseError):
            return Response({'detail':'反馈暂未确认，请稍后重试原操作。'},status=503)
        return super().handle_exception(exc)

    @transaction.atomic
    def post(self,request):
        required=set(SubmitSerializer().fields)
        if request.query_params or not isinstance(request.data,dict) or set(request.data)!=required:
            raise ValidationError('反馈字段不正确，请核对后提交。')
        serializer=SubmitSerializer(data=request.data);serializer.is_valid(raise_exception=True)
        data=serializer.validated_data
        actor=private_digest('feedback:guest:'+client_identity(request)[0] if self.guest else 'feedback:user:'+str(request.user.pk))
        fingerprint=digest(request.data)
        old=SiteFeedback.objects.filter(operation_id=data['operation_id']).first()
        if not old:
            try:
                with transaction.atomic():
                    old=SiteFeedback.objects.create(user=None if self.guest else request.user,actor_key=actor,request_hash=fingerprint,**data)
            except IntegrityError:
                old=SiteFeedback.objects.get(operation_id=data['operation_id'])
        if old.actor_key!=actor or old.request_hash!=fingerprint:
            raise FeedbackChanged()
        # The receipt alone cannot retrieve another person's feedback. No token
        # or contact is included in a public lookup endpoint.
        return Response({'version':VERSION,'owner_id':None if self.guest else request.user.pk,
            'receipt':str(old.receipt),'status':old.status})

    def get(self,request):
        return feedback_list(request,SiteFeedback.objects.filter(user=request.user),False)


class GuestFeedbackView(FeedbackView):
    authentication_classes=()
    permission_classes=(permissions.AllowAny,)
    http_method_names=['post','options']
    guest=True


def feedback_list(request,query,staff):
    if set(request.query_params)-{'page','status'} or any(len(request.query_params.getlist(k))!=1 for k in request.query_params):
        raise ValidationError('反馈列表参数不正确。')
    raw=request.query_params.get('page','1')
    state=request.query_params.get('status','')
    if not raw.isascii() or not raw.isdecimal() or not 1<=int(raw)<=10000 or state not in ('',*STATUSES):
        raise ValidationError('页码或处理状态不正确。')
    if state:
        query=query.filter(status=state)
    page=int(raw)
    with readonly_snapshot():
        count=query.count();pages=max(1,(count+9)//10)
        if page>pages:
            raise ValidationError('该反馈页已不存在，请返回第一页。')
        rows=list(query.order_by('-created_at','-pk')[(page-1)*10:page*10])
    return Response({'version':VERSION,'owner_id':None if staff else request.user.pk,
        'staff':staff,'count':count,'page':page,'pages':pages,'results':[item(r,staff) for r in rows]})


class StaffFeedbackView(FeedbackView):
    permission_classes=(FeedbackStaffPermission,)
    http_method_names=['get','patch','head','options']

    def get(self,request,receipt=None):
        if receipt is not None:
            raise ValidationError('请通过处理队列查看反馈。')
        return feedback_list(request,SiteFeedback.objects.all(),True)

    @transaction.atomic
    def patch(self,request,receipt):
        raw=request.data
        if request.query_params or not isinstance(raw,dict) or set(raw)!={'revision','operation_id','status','public_reply','staff_note'}:
            raise ValidationError('请提交明确的反馈处理内容。')
        if (type(raw['revision']) is not int or raw['revision']<0 or raw['status'] not in STATUSES
            or any(not isinstance(raw[k],str) or len(raw[k])>1000 or '\x00' in raw[k] for k in ('public_reply','staff_note'))):
            raise ValidationError('处理状态或回复内容不正确。')
        try:
            operation=UUID(str(raw['operation_id']))
        except (ValueError,TypeError):
            raise ValidationError('操作标识不正确。') from None
        row=SiteFeedback.objects.select_for_update().filter(receipt=receipt).first()
        if not row:
            raise NotFound('反馈不存在。')
        fingerprint=digest(raw)
        if row.review_operation==operation:
            if row.review_hash!=fingerprint:
                raise FeedbackChanged()
        else:
            if row.revision!=raw['revision']:
                raise FeedbackChanged()
            row.status,row.public_reply,row.staff_note=raw['status'],raw['public_reply'],raw['staff_note']
            row.revision+=1;row.updated_at=timezone.now();row.review_operation=operation;row.review_hash=fingerprint;row.save()
        return Response({'version':VERSION,'item':item(row,True)})
