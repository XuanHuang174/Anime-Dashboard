import base64
import json
import hmac
import ipaddress
import logging
import re
import socket
from decimal import Decimal, InvalidOperation
from io import BytesIO
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import requests
from PIL import Image, ImageOps, UnidentifiedImageError
from django.conf import settings
from django.core.exceptions import ValidationError as DjangoValidationError
from django.contrib.auth import get_user_model
from django.contrib.auth.tokens import default_token_generator
from django.core.files.base import ContentFile
from django.db import DatabaseError, IntegrityError, transaction
from django.db.models import (
    Avg,
    BooleanField,
    Case,
    CharField,
    Count,
    DecimalField,
    Exists,
    F,
    IntegerField,
    OuterRef,
    Q,
    Subquery,
    Value,
    When,
)
from django.db.models.functions import Cast, Substr, Coalesce
from django.db.models.fields.json import KeyTextTransform, KeyTransform
from django.http import HttpResponse
from django.utils import timezone
from django.utils.encoding import force_bytes, force_str
from django.utils.decorators import method_decorator
from django.utils.http import urlsafe_base64_decode, urlsafe_base64_encode
from django.views.decorators.cache import never_cache
from django_ratelimit.decorators import ratelimit
from rest_framework import filters, generics, mixins, parsers, permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import (
    NotAuthenticated,
    PermissionDenied,
    ValidationError as DRFValidationError,
)
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from .email_service import EmailDeliveryError, send_transactional_email
from .daily_push import fetch_today_bangumi_items, send_daily_pushes
from .rating_config import normalized_rating_preferences, validate_rating_preferences
from .quick_filtering import scalar_filters, matches_metadata, preview_config
from .quick_filter_ordering import QuickFilterOrderMixin
from .models import (
    Anime,
    FeaturedQuickFilter,
    FeaturedSubmission,
    UserAnimeRecord,
    UserAnimeTag,
    UserNotification,
    UserProfile,
    UserQuickFilter,
)
from .pagination import UserAnimeRecordPagination
from .serializers import (
    AccountDeletionSerializer,
    AdminFeaturedSubmissionSerializer,
    AdminPublicJournalProfileSerializer,
    AdminRejectReasonSerializer,
    AnimeSerializer,
    ChangePasswordSerializer,
    CustomTokenObtainPairSerializer,
    FeaturedSubmissionCreateSerializer,
    FeaturedSubmissionSerializer,
    FeaturedQuickFilterSerializer,
    JsonStringMapField,
    JournalRecordImportSerializer,
    PasswordResetConfirmSerializer,
    PasswordResetRequestSerializer,
    PrivateAnimeMetadataSerializer,
    PublicFeaturedSubmissionSerializer,
    PublicJournalLobbySerializer,
    PublicJournalStatusSerializer,
    PublicUserProfileSerializer,
    UserRegistrationSerializer,
    UserAnimeRecordAddSerializer,
    UserAnimeRecordSerializer,
    UserNotificationSerializer,
    UserProfileSerializer,
    UserQuickFilterSerializer,
)
from .tag_services import (
    get_record_tag_colors,
    initialize_record_tag_colors,
    replace_record_tag_colors,
)
from .throttles import SensitiveAuthRateThrottle, AuthSustainedThrottle, LoginAccountThrottle
from .journal_sources import source_ticket, validate_record_source
from .showcase_services import (PUBLICATION_CONTRACT, confirm_showcase_publication,
    imported_visibility_defaults, publication_candidates, publish_new_showcase_record)
from .showcase_policy import filter_publication_content, PublicContentResponseMixin
from .utils.scraper import MetadataScraper, MetadataScraperError


logger = logging.getLogger(__name__)


IMAGE_PROXY_MAX_BYTES = 3_000_000
IMAGE_PROXY_MAX_SOURCE_BYTES = 12_000_000
IMAGE_PROXY_MAX_PIXELS = 24_000_000
IMAGE_PROXY_MAX_DIMENSION = 2400
IMAGE_PROXY_CHUNK_SIZE = 64 * 1024
IMAGE_PROXY_ALLOWED_TYPES = {
    "image/avif",
    "image/gif",
    "image/jpeg",
    "image/png",
    "image/webp",
}


def _compress_proxy_image(image_data):
    """Return a canvas-safe JPEG that remains below the proxy response limit."""

    try:
        with Image.open(BytesIO(image_data)) as source:
            width, height = source.size
            if width <= 0 or height <= 0 or width * height > IMAGE_PROXY_MAX_PIXELS:
                raise ValueError("远程图片像素尺寸过大。")

            frame = ImageOps.exif_transpose(source)
            frame.thumbnail(
                (IMAGE_PROXY_MAX_DIMENSION, IMAGE_PROXY_MAX_DIMENSION),
                Image.Resampling.LANCZOS,
            )
            if frame.mode in {"RGBA", "LA"} or (
                frame.mode == "P" and "transparency" in frame.info
            ):
                rgba_frame = frame.convert("RGBA")
                flattened = Image.new("RGB", rgba_frame.size, "white")
                flattened.paste(rgba_frame, mask=rgba_frame.getchannel("A"))
                frame = flattened
            else:
                frame = frame.convert("RGB")

            for quality in (86, 78, 70, 62):
                output = BytesIO()
                frame.save(
                    output,
                    format="JPEG",
                    quality=quality,
                    optimize=True,
                    progressive=True,
                )
                compressed = output.getvalue()
                if len(compressed) <= IMAGE_PROXY_MAX_BYTES:
                    return compressed, "image/jpeg"
    except (Image.DecompressionBombError, UnidentifiedImageError, OSError) as error:
        raise ValueError("远程图片内容无效或无法安全处理。") from error

    raise ValueError("远程图片压缩后仍超过 3MB。")


def _validate_public_image_url(value):
    """Reject malformed and non-public targets before making an HTTP request."""

    parsed = urlsplit(str(value or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("仅支持有效的 HTTP(S) 图片地址。")
    if parsed.username or parsed.password:
        raise ValueError("图片地址不能包含用户凭据。")

    try:
        address_info = socket.getaddrinfo(
            parsed.hostname,
            parsed.port or (443 if parsed.scheme == "https" else 80),
            type=socket.SOCK_STREAM,
        )
    except socket.gaierror as error:
        raise ValueError("图片域名无法解析。") from error

    addresses = {entry[4][0] for entry in address_info}
    if not addresses:
        raise ValueError("图片域名无法解析。")
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if not ip.is_global:
            raise ValueError("不允许访问内网或本机图片地址。")

    return parsed.geturl()


class ImageProxyView(APIView):
    """Return a small public image as a Base64 data URL for canvas export."""

    permission_classes = (permissions.IsAuthenticated,)

    @method_decorator(
        ratelimit(
            group="image-proxy",
            key="user",
            rate="30/m",
            method="GET",
            block=False,
        )
    )
    def get(self, request):
        if getattr(request, "limited", False):
            return Response(
                {"detail": "图片代理请求过于频繁，请稍后再试。"},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        try:
            image_url = _validate_public_image_url(
                request.query_params.get("url", "")
            )
        except ValueError as error:
            return Response(
                {"detail": str(error)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        response = None
        try:
            response = requests.get(
                image_url,
                stream=True,
                timeout=5,
                allow_redirects=False,
            )
            if response.status_code != status.HTTP_200_OK:
                return Response(
                    {"detail": "远程图片读取失败。"},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            content_length = response.headers.get("Content-Length")
            if content_length:
                try:
                    declared_size = int(content_length)
                except (TypeError, ValueError):
                    return Response(
                        {"detail": "远程图片大小信息无效。"},
                        status=status.HTTP_502_BAD_GATEWAY,
                    )
                if declared_size > IMAGE_PROXY_MAX_SOURCE_BYTES:
                    return Response(
                        {"detail": "远程图片源文件不能超过 12MB。"},
                        status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    )

            content_type = response.headers.get("Content-Type", "")
            mime_type = content_type.split(";", 1)[0].strip().lower()
            if mime_type not in IMAGE_PROXY_ALLOWED_TYPES:
                return Response(
                    {"detail": "远程地址返回的不是受支持的图片格式。"},
                    status=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                )

            image_data = bytearray()
            for chunk in response.iter_content(chunk_size=IMAGE_PROXY_CHUNK_SIZE):
                if not chunk:
                    continue
                image_data.extend(chunk)
                if len(image_data) > IMAGE_PROXY_MAX_SOURCE_BYTES:
                    return Response(
                        {"detail": "远程图片源文件不能超过 12MB。"},
                        status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    )

            if not image_data:
                return Response(
                    {"detail": "远程图片内容为空。"},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            if len(image_data) > IMAGE_PROXY_MAX_BYTES:
                try:
                    image_data, mime_type = _compress_proxy_image(image_data)
                except ValueError as error:
                    return Response(
                        {"detail": str(error)},
                        status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    )

            encoded = base64.b64encode(image_data).decode("ascii")
            return Response({"data_url": f"data:{mime_type};base64,{encoded}"})
        except requests.RequestException:
            logger.warning("Image proxy upstream request failed.", exc_info=True)
            return Response(
                {"detail": "远程图片请求超时或连接失败。"},
                status=status.HTTP_504_GATEWAY_TIMEOUT,
            )
        finally:
            if response is not None:
                response.close()


class DailyPushCronView(APIView):
    """Hidden scheduler endpoint protected by a shared query-string secret."""

    authentication_classes = ()
    permission_classes = (permissions.AllowAny,)

    def get(self, request):
        configured_token = settings.CRON_SECRET_KEY
        supplied_token = request.query_params.get("token", "")
        if not configured_token:
            logger.error("Daily push endpoint called without CRON_SECRET_KEY configured.")
            return Response(
                {"detail": "Forbidden"},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not supplied_token or not hmac.compare_digest(
            supplied_token,
            configured_token,
        ):
            return Response(
                {"detail": "Forbidden"},
                status=status.HTTP_403_FORBIDDEN,
            )

        try:
            calendar_items = fetch_today_bangumi_items()
        except Exception:
            logger.exception("Bangumi daily calendar fetch failed.")
            return Response(
                {"detail": "Bangumi 日历读取失败，本次未发送邮件。"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        result = send_daily_pushes(calendar_items)
        return Response(
            {
                "detail": "每日新番推送任务执行完成。",
                "calendar_items": len(calendar_items),
                **result,
            }
        )


def _is_stale_bangumi_proxy_url(value):
    """Recognize proxy URLs that must not replace a persisted media file."""

    parsed = urlsplit(str(value or "").strip())
    hostname = (parsed.hostname or "").casefold()
    proxy_hosts = {"bgm-img-proxy.xhcytus100.workers.dev"}
    configured_proxy_value = str(
        getattr(settings, "BANGUMI_PROXY_IMAGE", "") or ""
    ).strip()
    if configured_proxy_value and "://" not in configured_proxy_value:
        configured_proxy_value = f"https://{configured_proxy_value}"
    configured_proxy = urlsplit(configured_proxy_value)
    if configured_proxy.hostname:
        proxy_hosts.add(configured_proxy.hostname.casefold())
    return parsed.scheme in {"http", "https"} and hostname in proxy_hosts


class IsSuperUser(permissions.BasePermission):
    """Allow access only to authenticated Django superusers."""

    message = "仅超级管理员可以访问该接口。"

    def has_permission(self, request, view):
        return bool(
            request.user
            and request.user.is_authenticated
            and request.user.is_superuser
        )


class IsAuthenticatedForExternalMetadata(permissions.IsAuthenticated):
    """Give unauthenticated scraper requests a useful login instruction."""

    message = "请先登录后再使用番剧智能搜索与自动填充功能。"


class ExternalMetadataAPIView(APIView):
    """Shared authentication behavior for third-party metadata endpoints."""

    permission_classes = (IsAuthenticatedForExternalMetadata,)
    authentication_required_message = (
        "请先登录后再使用番剧智能搜索与自动填充功能。"
    )

    def permission_denied(self, request, message=None, code=None):
        if not request.user or not request.user.is_authenticated:
            raise NotAuthenticated(self.authentication_required_message)
        return super().permission_denied(request, message=message, code=code)


class ExternalAnimeSearchView(ExternalMetadataAPIView):
    """Proxy Bangumi subject search without exposing third-party details."""

    @method_decorator(
        ratelimit(
            group="external-anime-search",
            key="user",
            rate="30/m",
            method="GET",
            block=False,
        )
    )
    def get(self, request):
        if getattr(request, "limited", False):
            return Response(
                {
                    "detail": (
                        "你的手速太快啦！键盘要冒烟了，请休息一分钟~"
                    ),
                    "code": "rate_limited",
                },
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        keyword = request.query_params.get("q", "").strip()
        if not keyword:
            return Response(
                {"detail": "请输入需要搜索的番剧名称。"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if len(keyword) > 100:
            return Response(
                {"detail": "搜索关键词不能超过 100 个字符。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            results = MetadataScraper.search_bangumi(keyword)
        except MetadataScraperError as exc:
            logger.warning("Bangumi search failed: %s", exc)
            return Response(
                {"detail": "Bangumi 暂时无法访问，请稍后重试。"},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(results)


class ExternalAnimeAutofillView(ExternalMetadataAPIView):
    """Return a flat payload that maps directly to AddAnimeModal state."""

    @method_decorator(
        ratelimit(
            group="external-anime-autofill",
            key="user",
            rate="100/h",
            method="GET",
            block=False,
        )
    )
    def get(self, request):
        if getattr(request, "limited", False):
            return Response(
                {
                    "detail": (
                        "电波过载！一小时内录入了太多番剧，请稍后再试。"
                    ),
                    "code": "rate_limited",
                },
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        subject_id = request.query_params.get("id", "").strip()
        anime_name = request.query_params.get("name", "").strip()
        if not subject_id:
            return Response(
                {"detail": "缺少 Bangumi 条目 ID。"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if anime_name and len(anime_name) > 200:
            return Response(
                {"detail": "番剧名称不能超过 200 个字符。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            details = MetadataScraper.get_bangumi_details(subject_id)
        except ValueError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except MetadataScraperError as exc:
            logger.warning("Bangumi details request failed: %s", exc)
            return Response(
                {"detail": "Bangumi 条目详情暂时无法访问，请稍后重试。"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        moegirl_keyword = anime_name or details["chinese_title"]
        baike_url = MetadataScraper.get_moegirl_url(moegirl_keyword)
        return Response(
            {
                "bangumiId": details["bangumi_id"],
                "bangumiUrl": f'https://bgm.tv/subject/{details["bangumi_id"]}',
                "autofillTicket": source_ticket(request.user, details['bangumi_id']),
                "chineseTitle": details["chinese_title"],
                "japaneseTitle": details["japanese_title"],
                "airDate": details["air_date"],
                "airingPeriod": details["airing_period"],
                "studio": details["studio"],
                "episodes": details["episodes"],
                "description": details["description"],
                "posterUrl": details["poster_url"],
                "tags": details["tags"],
                "baikeUrl": baike_url,
            }
        )


class BangumiCollectionSummaryView(ExternalMetadataAPIView):
    """Return the collection size without importing any records."""

    PAGE_SIZE = 20

    @method_decorator(
        ratelimit(
            group="bangumi-collection-summary",
            key="user",
            rate="10/m",
            method="GET",
            block=False,
        )
    )
    def get(self, request):
        if getattr(request, "limited", False):
            return Response(
                {"detail": "请求太频繁啦，请稍等一分钟再读取收藏。"},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
        uid = request.query_params.get("uid", "").strip()
        try:
            payload = MetadataScraper.get_user_anime_collections(
                uid,
                offset=0,
                limit=1,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except MetadataScraperError as exc:
            logger.warning("Bangumi collection summary failed uid=%s: %s", uid, exc)
            return Response(
                {"detail": "无法读取该 Bangumi 用户的动画收藏，请确认 UID 和收藏可见性。"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        total = max(0, int(payload.get("total") or 0))
        return Response(
            {
                "uid": uid,
                "total": total,
                "page_size": self.PAGE_SIZE,
                "total_pages": (total + self.PAGE_SIZE - 1) // self.PAGE_SIZE,
            }
        )


class BangumiCollectionBatchImportView(ExternalMetadataAPIView):
    """Import at most 20 collection entries into the current user's journal."""

    PAGE_SIZE = 20
    STATUS_MAP = {
        1: UserAnimeRecord.WatchStatus.PLAN_TO_WATCH,
        2: UserAnimeRecord.WatchStatus.COMPLETED,
        3: UserAnimeRecord.WatchStatus.WATCHING,
        4: UserAnimeRecord.WatchStatus.ON_HOLD,
        5: UserAnimeRecord.WatchStatus.ON_HOLD,
    }

    @staticmethod
    def _clean_tags(value):
        if not isinstance(value, list):
            return []
        return list(dict.fromkeys(
            str(tag).strip()[:50]
            for tag in value
            if str(tag).strip()
        ))[:8]

    @staticmethod
    def _score(value):
        try:
            score = Decimal(str(value))
        except (InvalidOperation, TypeError, ValueError):
            return None
        return score if Decimal("0") < score <= Decimal("10") else None

    @staticmethod
    def _nonnegative_int(value):
        try:
            return max(0, int(value or 0))
        except (TypeError, ValueError):
            return 0

    @classmethod
    def _subject_defaults(cls, subject, *, request_user, details=None, baike_url=""):
        details = details if isinstance(details, dict) else {}
        images = subject.get("images") if isinstance(subject.get("images"), dict) else {}
        poster_url = MetadataScraper.proxy_bangumi_image_url(
            details.get("poster_url")
            or images.get("large")
            or images.get("common")
            or images.get("medium")
            or images.get("small")
            or ""
        )
        chinese_title = str(
            details.get("chinese_title")
            or subject.get("name_cn")
            or subject.get("name")
            or ""
        ).strip()
        while chinese_title.startswith('《') and chinese_title.endswith('》'):
            chinese_title = chinese_title[1:-1].strip()
        chinese_title = chinese_title[:200]
        if not chinese_title:
            raise ValueError("收藏条目缺少番剧名称")
        japanese_title = str(
            details.get("japanese_title") or subject.get("name") or ""
        ).strip()[:200]
        air_date = str(details.get("air_date") or subject.get("date") or "").strip()
        airing_period = (
            details.get("airing_period")
            or MetadataScraper._to_airing_period(air_date)
            or "未定档"
        )
        episodes = (
            details.get("episodes")
            or subject.get("eps")
            or subject.get("eps_count")
            or ""
        )
        detail_tags = cls._clean_tags(
            str(details.get("tags") or "").replace("，", ",").split(",")
        )
        return {
            "chinese_title": chinese_title,
            "japanese_title": japanese_title,
            "airing_period": str(airing_period)[:32],
            "studio": str(details.get("studio") or "").strip()[:200],
            "episodes": str(episodes)[:50],
            "description": str(details.get("description") or "").strip(),
            "poster_url": poster_url,
            "baike_url": str(baike_url or "").strip(),
            "base_tags": detail_tags,
            **imported_visibility_defaults(request_user),
        }

    @staticmethod
    def _fetch_subject_details(bgm_id, fallback_name):
        """Fetch full metadata without making one failed item abort its batch."""

        try:
            details = MetadataScraper.get_bangumi_details(bgm_id)
        except (MetadataScraperError, ValueError) as exc:
            logger.warning(
                "Bangumi details enrichment failed subject=%s: %s",
                bgm_id,
                exc,
            )
            details = {}

        keyword = str(
            details.get("chinese_title") or fallback_name or ""
        ).strip()
        try:
            baike_url = MetadataScraper.get_moegirl_url(keyword)
        except Exception as exc:
            logger.warning(
                "Moegirl URL enrichment failed subject=%s: %s",
                bgm_id,
                exc,
            )
            baike_url = ""
        return details, baike_url

    @classmethod
    def _get_or_update_anime(cls, *, bgm_id, defaults):
        """Attach legacy rows first, then use bgm_id as the stable identity."""

        anime = Anime.objects.filter(bgm_id=bgm_id).first()
        if anime is not None:
            safe_updates = {
                key: value
                for key, value in defaults.items()
                if value not in (None, "")
                and key not in ("is_active", "hidden_reason")
                and not getattr(anime, key, None)
            }
            for key, value in safe_updates.items():
                setattr(anime, key, value)
            if safe_updates:
                anime.save(update_fields=[*safe_updates.keys(), "updated_at"])
            return anime, False

        legacy = Anime.objects.filter(
            chinese_title=defaults["chinese_title"],
            japanese_title=defaults["japanese_title"],
            airing_period=defaults["airing_period"],
            bgm_id__isnull=True,
        ).first()
        if legacy is not None:
            legacy.bgm_id = bgm_id
            legacy.save(update_fields=("bgm_id", "updated_at"))
            return legacy, False

        # Another importer/recommendation request may have created this identity
        # since the initial lookup. Never overwrite its visibility/moderation
        # state with the losing request's creation defaults.
        return Anime.objects.get_or_create(bgm_id=bgm_id, defaults=defaults)

    @staticmethod
    def _poster_object_exists(anime):
        """Return whether the FileField points at a real storage object."""

        if not anime.poster_image or not anime.poster_image.name:
            return False
        try:
            return anime.poster_image.storage.exists(anime.poster_image.name)
        except Exception:
            # A transient HEAD failure must not make us overwrite a valid image.
            logger.exception(
                "Bangumi poster existence check failed subject=%s key=%s",
                anime.bgm_id,
                anime.poster_image.name,
            )
            return True

    @classmethod
    def _ensure_poster_persisted(cls, *, anime, poster_url, bgm_id):
        """Repair stale FileField keys and verify newly uploaded poster objects."""

        if not poster_url or cls._poster_object_exists(anime):
            return anime.poster_image.name if anime.poster_image else None

        stale_name = anime.poster_image.name if anime.poster_image else ""
        if stale_name:
            logger.warning(
                "Bangumi poster key is missing; re-uploading subject=%s key=%s",
                bgm_id,
                stale_name,
            )
            # Clear only the database reference. Never delete storage objects here.
            anime.poster_image = None
            anime.save(update_fields=("poster_image", "updated_at"))

        for attempt in range(1, 3):
            downloaded = MetadataScraper.download_bangumi_poster(poster_url)
            if downloaded is None:
                logger.warning(
                    "Bangumi poster download returned no file subject=%s attempt=%s",
                    bgm_id,
                    attempt,
                )
                continue

            try:
                downloaded.seek(0)
                anime.poster_image.save(downloaded.name, downloaded, save=True)
                stored_name = anime.poster_image.name
                if anime.poster_image.storage.exists(stored_name):
                    return stored_name

                logger.error(
                    "Bangumi poster upload produced a missing object subject=%s "
                    "attempt=%s key=%s",
                    bgm_id,
                    attempt,
                    stored_name,
                )
            except Exception:
                logger.exception(
                    "Bangumi poster persistence failed subject=%s attempt=%s",
                    bgm_id,
                    attempt,
                )

            # Do not retain an R2-looking key when the object cannot be read.
            # The remote poster_url remains available as the display fallback.
            anime.poster_image = None
            anime.save(update_fields=("poster_image", "updated_at"))

        return None

    @method_decorator(
        ratelimit(
            group="bangumi-collection-batch",
            key="user",
            rate="100/m",
            method="POST",
            block=False,
        )
    )
    def post(self, request):
        if getattr(request, "limited", False):
            return Response(
                {"detail": "批量导入速度太快啦，请稍等一分钟后继续。"},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        uid = str(request.data.get("uid", "")).strip()
        try:
            offset = max(0, int(request.data.get("offset", 0)))
            limit = max(1, min(self.PAGE_SIZE, int(request.data.get("limit", self.PAGE_SIZE))))
            payload = MetadataScraper.get_user_anime_collections(
                uid,
                offset=offset,
                limit=limit,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except MetadataScraperError as exc:
            logger.warning(
                "Bangumi collection batch failed uid=%s offset=%s: %s",
                uid,
                request.data.get("offset"),
                exc,
            )
            return Response(
                {"detail": "这一批 Bangumi 收藏读取失败，请稍后重试。"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        collection_items = payload.get("data", [])
        current_count = UserAnimeRecord.objects.filter(user=request.user).count()
        created = updated = skipped = failed = 0
        errors = []
        publication_notices = []

        for collection in collection_items:
            if not isinstance(collection, dict):
                failed += 1
                continue
            subject = collection.get("subject")
            if not isinstance(subject, dict):
                subject = {}
            try:
                bgm_id = int(collection.get("subject_id") or subject.get("id"))
                if bgm_id <= 0:
                    raise ValueError("缺少有效的 subject_id")

                details, baike_url = self._fetch_subject_details(
                    bgm_id,
                    subject.get("name_cn") or subject.get("name"),
                )

                with transaction.atomic():
                    # Share the same capacity lock as journal add and recommendation want.
                    get_user_model().objects.select_for_update().get(pk=request.user.pk)
                    defaults = self._subject_defaults(
                        subject,
                        request_user=request.user,
                        details=details,
                        baike_url=baike_url,
                    )
                    anime, anime_created = self._get_or_update_anime(
                        bgm_id=bgm_id,
                        defaults=defaults,
                    )

                    existing_record = UserAnimeRecord.objects.filter(
                        user=request.user,
                        anime=anime,
                    ).first()
                    if existing_record is None and UserAnimeRecord.objects.filter(user=request.user).count() >= settings.USER_ANIME_RECORD_LIMIT:
                        raise PermissionDenied("您的追番记录已达到容量上限")

                    private_poster_name = self._ensure_poster_persisted(
                        anime=anime,
                        poster_url=defaults.get("poster_url"),
                        bgm_id=bgm_id,
                    )

                    collection_tags = self._clean_tags(collection.get("tags"))
                    editable_tags = collection_tags or list(defaults.get("base_tags") or [])
                    record_defaults = {
                        "personal_score": self._score(collection.get("rate")),
                        "watch_status": self.STATUS_MAP.get(
                            int(collection.get("type") or 1),
                            UserAnimeRecord.WatchStatus.PLAN_TO_WATCH,
                        ),
                        "watched_eps": self._nonnegative_int(collection.get("ep_status")),
                        "total_eps": self._nonnegative_int(subject.get("eps")),
                        "review": str(collection.get("comment") or ""),
                        # Bangumi collection tags belong to this user. Persist
                        # them in the editable private snapshot rather than in
                        # the shared Anime row or a list-only display field.
                        "custom_tags": [],
                        "metadata_initialized": True,
                        "private_chinese_title": defaults["chinese_title"],
                        "private_japanese_title": defaults["japanese_title"],
                        "private_airing_period": defaults["airing_period"],
                        "private_studio": defaults["studio"],
                        "private_episodes": defaults["episodes"],
                        "private_description": defaults["description"],
                        "private_poster_url": defaults["poster_url"],
                        "private_poster_image": private_poster_name,
                        "private_baike_url": defaults["baike_url"],
                        "private_base_tags": editable_tags,
                    }
                    from .watch_history import watch_observation
                    with watch_observation('collection_import'):
                        record, record_created = UserAnimeRecord.objects.update_or_create(
                            user=request.user,
                            anime=anime,
                            defaults=record_defaults,
                        )
                    initialize_record_tag_colors(record=record, user=request.user)
                    publication = publish_new_showcase_record(record=record, created=record_created)
                    if publication and publication["status"] == "review_required":
                        if len(publication_notices) < 5:
                            publication_notices.append({"bangumi_id": bgm_id, **publication})
                    if record_created:
                        created += 1
                        current_count += 1
                    else:
                        updated += 1
            except PermissionDenied:
                raise
            except Exception as exc:
                failed += 1
                logger.exception(
                    "Bangumi collection item import failed uid=%s subject=%s",
                    uid,
                    collection.get("subject_id"),
                )
                if len(errors) < 5:
                    errors.append({
                        "subject_id": collection.get("subject_id"),
                        "detail": str(exc),
                    })

        fetched = len(collection_items)
        total = max(0, int(payload.get("total") or fetched))
        return Response(
            {
                "uid": uid,
                "offset": offset,
                "limit": limit,
                "total": total,
                "fetched": fetched,
                "processed": created + updated + skipped + failed,
                "created": created,
                "updated": updated,
                "skipped": skipped,
                "failed": failed,
                "errors": errors,
                "showcase_publication_notices": publication_notices,
                "next_offset": min(total, offset + fetched),
            }
        )


PRESET_QUICK_FILTER_TAGS = {
    "yuri": ("真百", "轻百", "真百合", "轻百合"),
    "moe": ("萌系", "日常"),
    "comedy": ("搞笑", "校园"),
    "og": ("原创", "治愈"),
}


def _search_variants(search):
    """Return tolerant season spellings while preserving ordinary keywords."""

    normalized = search.strip()
    variants = {normalized}
    season_match = re.fullmatch(
        r"(?P<year>(?:19|20|21)\d{2})\s*(?:[-/.年]\s*)?"
        r"(?:(?P<month>0?[147]|10)\s*月?|Q(?P<quarter>[1-4]))",
        normalized,
        flags=re.IGNORECASE,
    )
    if season_match:
        year = season_match.group("year")
        month = season_match.group("month")
        if month is None:
            month = {"1": 1, "2": 4, "3": 7, "4": 10}[
                season_match.group("quarter")
            ]
        month = int(month)
        variants.update((f"{year}-{month}", f"{year}-{month:02d}"))
    return tuple(value for value in variants if value)


def _anime_search_query(search, private=False):
    """Build title/studio/season matching for shared or per-user metadata."""

    variants = _search_variants(search)
    prefix = "private_" if private else "anime__"
    query = Q()
    for value in variants:
        query |= Q(**{f"{prefix}chinese_title__icontains": value})
        query |= Q(**{f"{prefix}japanese_title__icontains": value})
        query |= Q(**{f"{prefix}studio__icontains": value})
        query |= Q(**{f"{prefix}airing_period__icontains": value})
    return query


def _combined_record_tags(record):
    base_tags = (
        record.get("private_base_tags")
        if record.get("metadata_initialized")
        else record.get("anime__base_tags")
    )
    tags = set(base_tags or [])
    tags.update(record.get("custom_tags") or [])
    return tags


def _record_metadata_value(record, private_field, shared_field):
    if record.get("metadata_initialized"):
        return record.get(private_field)
    return record.get(shared_field)


def _apply_record_filters(queryset, request, filter_owner, *, draft_filter=None, private_plans=False):
    """Filter the complete record collection before DRF paginates it."""

    search = request.query_params.get("search", "").strip()
    tag = request.query_params.get("tag", "").strip()
    year = request.query_params.get("year", "").strip()
    status_value = request.query_params.get("status", "").strip()
    type_filter = request.query_params.get("type_filter", "all").strip()
    quick_filter_id = request.query_params.get("quick_filter", "").strip()

    if search:
        queryset = queryset.filter(
            (
                Q(metadata_initialized=True)
                & _anime_search_query(search, private=True)
            )
            | (
                Q(metadata_initialized=False)
                & _anime_search_query(search)
            )
        )
    if year and year != "all" and year.isdigit():
        queryset = queryset.filter(
            Q(
                metadata_initialized=True,
                private_airing_period__startswith=f"{year}-",
            )
            | Q(
                metadata_initialized=False,
                anime__airing_period__startswith=f"{year}-",
            )
        )
    valid_statuses = {choice for choice, _label in UserAnimeRecord.WatchStatus.choices}
    if status_value in valid_statuses:
        queryset = queryset.filter(watch_status=status_value)

    custom_filter = draft_filter
    if custom_filter is None and quick_filter_id.isdigit():
        custom_filter = UserQuickFilter.objects.filter(
            pk=int(quick_filter_id),
            user=filter_owner,
        ).first()

    if custom_filter is not None:
        private_plan = getattr(custom_filter, 'plan_state', 'any') != 'any' or getattr(custom_filter, 'plan_priority', None) is not None
        if private_plan and not private_plans:
            return queryset.none()
        queryset = scalar_filters(queryset, custom_filter)

    has_quick_metadata = custom_filter is not None and (
        custom_filter.tags or custom_filter.title_keywords or custom_filter.exclude_tags or custom_filter.exclude_title_keywords
        or custom_filter.year_from is not None or custom_filter.year_to is not None or custom_filter.review_state != 'any'
    )

    needs_tag_scan = (
        (tag and tag != "all")
        or (type_filter and type_filter != "all")
        or has_quick_metadata
    )
    if not needs_tag_scan:
        return queryset

    matched_ids = []
    records = queryset.values(
        "pk",
        "review",
        "metadata_initialized",
        "private_base_tags",
        "private_chinese_title",
        "private_japanese_title",
        "private_airing_period",
        "custom_tags",
        "anime__base_tags",
        "anime__chinese_title",
        "anime__japanese_title",
        "anime__airing_period",
    )
    for record in records.iterator(chunk_size=2000):
        tags = _combined_record_tags(record)
        title_upper = (
            _record_metadata_value(
                record,
                "private_chinese_title",
                "anime__chinese_title",
            )
            or ""
        ).upper()

        if tag and tag != "all" and tag not in tags:
            continue
        if type_filter == "special":
            if not ({"剧场版", "泡面番"} & tags or "OVA" in title_upper):
                continue
        elif type_filter in PRESET_QUICK_FILTER_TAGS:
            if not any(value in tags for value in PRESET_QUICK_FILTER_TAGS[type_filter]):
                continue

        if custom_filter is not None:
            period = _record_metadata_value(record, 'private_airing_period', 'anime__airing_period')
            japanese_title = _record_metadata_value(record, 'private_japanese_title', 'anime__japanese_title') or ''
            if not matches_metadata(custom_filter, tags=tags, title=title_upper, japanese_title=japanese_title, period=period, review=record['review']):
                continue

        matched_ids.append(record["pk"])

    return queryset.filter(pk__in=matched_ids)


def _order_record_queryset(queryset, sort_order):
    """Apply one stable global ordering before slicing into pages."""

    queryset = queryset.annotate(
        _unrated_order=Case(
            When(personal_score__isnull=True, then=Value(1)),
            default=Value(0),
            output_field=IntegerField(),
        ),
        _completed_order=Case(
            When(
                watch_status=UserAnimeRecord.WatchStatus.COMPLETED,
                then=Value(0),
            ),
            default=Value(1),
            output_field=IntegerField(),
        ),
        _effective_airing_period=Case(
            When(metadata_initialized=True, then=F("private_airing_period")),
            default=F("anime__airing_period"),
            output_field=CharField(),
        ),
        _effective_title=Case(
            When(metadata_initialized=True, then=F("private_chinese_title")),
            default=F("anime__chinese_title"),
            output_field=CharField(),
        ),
        _airing_year=Case(
            When(
                _effective_airing_period__regex=r"^\d{4}-(1|4|7|10)$",
                then=Cast(
                    Substr("_effective_airing_period", 1, 4),
                    output_field=IntegerField(),
                ),
            ),
            default=Value(0),
            output_field=IntegerField(),
        ),
        _airing_season=Case(
            When(
                _effective_airing_period__regex=r"^\d{4}-(1|4|7|10)$",
                then=Cast(
                    Substr("_effective_airing_period", 6),
                    output_field=IntegerField(),
                ),
            ),
            default=Value(0),
            output_field=IntegerField(),
        ),
    )

    orderings = {
        "date-asc": (
            "_unrated_order", "_airing_year", "_airing_season",
            "_completed_order", "_effective_title", "pk",
        ),
        "score-desc": (
            "_unrated_order", "-personal_score", "_completed_order",
            "-_airing_year", "-_airing_season", "pk",
        ),
        "score-asc": (
            "_unrated_order", "personal_score", "_completed_order",
            "-_airing_year", "-_airing_season", "pk",
        ),
        "updated-desc": (
            "_unrated_order", "-updated_at", "_completed_order", "pk",
        ),
        "updated-asc": (
            "_unrated_order", "updated_at", "_completed_order", "pk",
        ),
    }
    default_ordering = (
        "_unrated_order", "-_airing_year", "-_airing_season",
        "_completed_order", "_effective_title", "pk",
    )
    return queryset.order_by(*orderings.get(sort_order, default_ordering))


def _build_filter_options(queryset):
    """Return full-dataset filter choices instead of choices from one page."""

    tags = set()
    years = set()
    for record in queryset.values(
        "metadata_initialized",
        "private_base_tags",
        "private_airing_period",
        "custom_tags",
        "anime__base_tags",
        "anime__airing_period",
    ).iterator(chunk_size=2000):
        tags.update(_combined_record_tags(record))
        period = _record_metadata_value(
            record,
            "private_airing_period",
            "anime__airing_period",
        ) or ""
        year = period[:4]
        if year.isdigit():
            years.add(year)
    return {
        "tags": sorted(tags),
        "years": sorted(years, reverse=True),
    }


def _build_shared_journal_filter_options(queryset, owner):
    """Include the journal owner's live quick-filter configuration."""

    options = _build_filter_options(queryset)
    options["quick_filters"] = UserQuickFilterSerializer(
        UserQuickFilter.objects.filter(user=owner, plan_state='any', plan_priority__isnull=True).order_by('sort_order', 'pk'),
        many=True,
    ).data
    return options


def _build_record_stats(queryset, owner=None):
    """Calculate summary cards from the complete record queryset."""

    owner_id = getattr(owner, 'pk', None) or queryset.values_list('user_id', flat=True).first()
    rating_profile = UserProfile.objects.filter(user_id=owner_id).first()
    preferences = normalized_rating_preferences(rating_profile.rating_preferences if rating_profile else None)
    highlight = preferences['statistics']
    minimum, maximum = Decimal(str(highlight['min'])), Decimal(str(highlight['max']))
    completed_count = 0
    watching_count = 0
    scored_count = 0
    score_total = 0
    movie_count = 0
    ova_count = 0
    short_count = 0
    masterpiece_count = 0
    pending_count = 0

    records = queryset.values(
        "personal_score",
        "watch_status",
        "metadata_initialized",
        "private_chinese_title",
        "private_airing_period",
        "private_base_tags",
        "custom_tags",
        "anime__chinese_title",
        "anime__airing_period",
        "anime__base_tags",
    )
    for record in records.iterator(chunk_size=2000):
        score = record["personal_score"]
        title = _record_metadata_value(
            record,
            "private_chinese_title",
            "anime__chinese_title",
        ) or ""
        period = _record_metadata_value(
            record,
            "private_airing_period",
            "anime__airing_period",
        ) or ""
        tags = _combined_record_tags(record)

        if record["watch_status"] == UserAnimeRecord.WatchStatus.COMPLETED:
            completed_count += 1
        if record["watch_status"] == UserAnimeRecord.WatchStatus.WATCHING:
            watching_count += 1
        if score is not None:
            scored_count += 1
            score_total += score
            if minimum <= score <= maximum:
                masterpiece_count += 1
        if "剧场版" in title or "剧场版" in tags:
            movie_count += 1
        if "OVA" in title.upper() or "OVA" in tags:
            ova_count += 1
        if "泡面番" in tags:
            short_count += 1
        # Count the union once; an absent score is not a pending watch status.
        if (
            record["watch_status"] in (UserAnimeRecord.WatchStatus.PLAN_TO_WATCH, UserAnimeRecord.WatchStatus.ON_HOLD)
            or "待定" in period
            or "未定档" in period
        ):
            pending_count += 1

    average_score = (
        f"{score_total / scored_count:.2f}"
        if scored_count
        else "N/A"
    )
    return {
        "rating_preferences": preferences,
        "rating_revision": rating_profile.rating_revision if rating_profile else 0,
        "total_count": queryset.count(),
        "completed_count": completed_count,
        "watching_count": watching_count,
        "average_score": average_score,
        "movie_count": movie_count,
        "ova_count": ova_count,
        "short_count": short_count,
        "masterpiece_count": masterpiece_count,
        "pending_count": pending_count,
    }


class CustomTokenObtainPairView(TokenObtainPairView):
    """JWT login endpoint with Chinese errors and strict per-IP throttling."""

    serializer_class = CustomTokenObtainPairSerializer
    auth_throttle_scope = 'auth_login'
    throttle_classes = (SensitiveAuthRateThrottle, AuthSustainedThrottle, LoginAccountThrottle)


class CustomTokenRefreshView(TokenRefreshView):
    auth_throttle_scope = 'auth_refresh'
    throttle_classes = (SensitiveAuthRateThrottle, AuthSustainedThrottle)


class UserRegistrationView(APIView):
    """Create an inactive user and send a one-time activation link."""

    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()
    auth_throttle_scope = 'auth_register'
    throttle_classes = (SensitiveAuthRateThrottle, AuthSustainedThrottle)

    def post(self, request):
        serializer = UserRegistrationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        # Keep network I/O outside the database transaction so a slow provider
        # cannot hold a PostgreSQL transaction open for the whole HTTP request.
        with transaction.atomic():
            user = serializer.save()

        uid = urlsafe_base64_encode(force_bytes(user.pk))
        token = default_token_generator.make_token(user)
        query = urlencode({"uid": uid, "token": token})
        activation_url = f"{settings.FRONTEND_URL}/activate?{query}"

        try:
            send_transactional_email(
                subject="激活你的个人番剧汇总账户",
                message=(
                    "欢迎注册XuanHuang的番剧汇总网站。\n\n"
                    "请点击下面的链接完成邮箱验证：\n"
                    f"{activation_url}\n\n"
                    "如果这不是你的操作，请忽略本邮件。"
                ),
                recipient=user.email,
            )
        except EmailDeliveryError:
            # Do not leave an unusable inactive account when delivery fails.
            logger.exception("Activation email delivery failed for user_id=%s", user.pk)
            user.delete()
            return Response(
                {"detail": "激活邮件发送失败，请稍后重试。"},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        return Response(
            {"detail": "注册成功，请前往邮箱点击激活链接。"},
            status=status.HTTP_201_CREATED,
        )


class VerifyEmailView(APIView):
    """Activate an account from the uid/token received by the React page."""

    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()
    auth_throttle_scope = 'auth_confirm'
    throttle_classes = (SensitiveAuthRateThrottle, AuthSustainedThrottle)

    def post(self, request):
        uid = request.data.get("uid", "")
        token = request.data.get("token", "")
        user_model = get_user_model()

        try:
            user_id = force_str(urlsafe_base64_decode(uid))
            user = user_model.objects.get(pk=user_id)
        except (TypeError, ValueError, OverflowError, user_model.DoesNotExist):
            return Response(
                {"detail": "激活链接无效或已损坏。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if user.is_active:
            return Response({"detail": "账号已经激活，可以直接登录。"})
        if not default_token_generator.check_token(user, token):
            return Response(
                {"detail": "激活链接无效或已过期。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user.is_active = True
        user.save(update_fields=("is_active",))
        return Response({"detail": "账号激活成功，现在可以登录。"})


# Backward-compatible name for code that imported the original activation view.
UserActivationView = VerifyEmailView


class PasswordResetRequestView(APIView):
    """Send a short-lived password-reset link when the email exists."""

    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()
    auth_throttle_scope = 'auth_email'
    throttle_classes = (SensitiveAuthRateThrottle, AuthSustainedThrottle)

    def post(self, request):
        serializer = PasswordResetRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        email = serializer.validated_data["email"]
        user = get_user_model().objects.filter(email__iexact=email).first()

        # Always return the same response so this public endpoint cannot be used
        # to discover which email addresses have registered accounts.
        response_data = {
            "detail": "如果该邮箱已注册，密码重置邮件将很快发送。",
        }
        if user is None:
            return Response(response_data, status=status.HTTP_200_OK)

        uid = urlsafe_base64_encode(force_bytes(user.pk))
        token = default_token_generator.make_token(user)
        query = urlencode({"uid": uid, "token": token})
        reset_url = f"{settings.FRONTEND_URL}/reset-password?{query}"

        try:
            send_transactional_email(
                subject="重置你的个人番剧汇总账户密码",
                message=(
                    "我们收到了重置你账户密码的请求。\n\n"
                    "请点击下面的链接设置新密码：\n"
                    f"{reset_url}\n\n"
                    "如果这不是你的操作，请忽略本邮件，你的密码不会发生改变。"
                ),
                recipient=user.email,
            )
        except EmailDeliveryError:
            logger.exception("Password reset email delivery failed for user_id=%s", user.pk)
            return Response(
                {"detail": "密码重置邮件发送失败，请稍后重试。"},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        return Response(response_data, status=status.HTTP_200_OK)


class PasswordResetConfirmView(APIView):
    """Replace a password after validating its uid/token pair."""

    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()
    auth_throttle_scope = 'auth_confirm'
    throttle_classes = (SensitiveAuthRateThrottle, AuthSustainedThrottle)

    def post(self, request):
        uid = request.data.get("uid", "")
        token = request.data.get("token", "")
        user_model = get_user_model()

        try:
            user_id = force_str(urlsafe_base64_decode(uid))
            user = user_model.objects.get(pk=user_id)
        except (TypeError, ValueError, OverflowError, user_model.DoesNotExist):
            return Response(
                {"detail": "密码重置链接无效或已损坏。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not default_token_generator.check_token(user, token):
            return Response(
                {"detail": "密码重置链接无效或已过期。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = PasswordResetConfirmSerializer(
            data=request.data,
            context={"user": user},
        )
        serializer.is_valid(raise_exception=True)
        user.set_password(serializer.validated_data["new_password"])
        user.save(update_fields=("password",))
        return Response({"detail": "密码重置成功，请使用新密码登录。"})


class CurrentUserTagPresetsView(APIView):
    permission_classes = (permissions.IsAuthenticated,)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'private, no-store'
        return response

    def get(self, request):
        profile, _ = UserProfile.objects.get_or_create(user=request.user)
        return Response({'tags': profile.tag_presets})

    @transaction.atomic
    def post(self, request):
        return self.change(request, remove=False)

    @transaction.atomic
    def delete(self, request):
        return self.change(request, remove=True)

    def change(self, request, remove):
        from rest_framework import serializers
        if not isinstance(request.data, dict):
            raise serializers.ValidationError('请提交包含 tag 的 JSON 对象。')
        field = serializers.CharField(max_length=50, allow_blank=False)
        tag = field.run_validation(request.data.get('tag'))
        # Serialize updates for this account without replacing another tab's list.
        get_user_model().objects.select_for_update().get(pk=request.user.pk)
        profile, _ = UserProfile.objects.select_for_update().get_or_create(user=request.user)
        tags = list(profile.tag_presets)
        existing = next((value for value in tags if value.casefold() == tag.casefold()), None)
        if remove:
            tags = [value for value in tags if value != existing]
        elif existing is None:
            if len(tags) >= 64:
                raise serializers.ValidationError({'tag': '常用标签最多保存 64 个。'})
            tags.append(tag)
        profile.tag_presets = tags
        profile.save(update_fields=['tag_presets'])
        return Response({'tags': tags})


class CurrentUserProfileView(generics.RetrieveUpdateAPIView):
    """Retrieve or partially update only the authenticated user's profile."""

    serializer_class = UserProfileSerializer
    permission_classes = (permissions.IsAuthenticated,)
    parser_classes = (parsers.JSONParser, parsers.FormParser, parsers.MultiPartParser)
    http_method_names = ("get", "patch", "options")

    def get_object(self):
        profile, _ = UserProfile.objects.get_or_create(user=self.request.user)
        return profile


class PublicJournalAccessView(APIView):
    """Apply for or immediately cancel a public-journal pass."""

    permission_classes = (permissions.IsAuthenticated,)

    @transaction.atomic
    def post(self, request):
        profile, _created = UserProfile.objects.select_for_update().get_or_create(
            user=request.user,
        )
        if profile.public_status == UserProfile.PublicStatus.APPROVED:
            return Response(
                {
                    "detail": "你的手账已经公开，无需重复申请。",
                    **PublicJournalStatusSerializer(profile).data,
                },
            )
        if profile.public_status != UserProfile.PublicStatus.PENDING:
            profile.public_status = UserProfile.PublicStatus.PENDING
            profile.is_public = False
            profile.save(update_fields=("public_status", "is_public"))
        return Response(
            {
                "detail": "分享申请已提交，请等待管理员审核。",
                **PublicJournalStatusSerializer(profile).data,
            },
        )

    @transaction.atomic
    def patch(self, request):
        profile, _created = UserProfile.objects.select_for_update().get_or_create(
            user=request.user,
        )
        profile.public_status = UserProfile.PublicStatus.PRIVATE
        profile.is_public = False
        profile.save(update_fields=("public_status", "is_public"))
        return Response(
            {
                "detail": "已取消分享，你的手账已立即恢复私密。",
                **PublicJournalStatusSerializer(profile).data,
            },
        )


def _public_journal_profiles():
    """Build public lobby cards with database aggregates and three poster rows."""

    records = (
        UserAnimeRecord.objects.filter(user_id=OuterRef("user_id"))
        .annotate(
            effective_poster_url=Case(
                When(
                    metadata_initialized=True,
                    then=F("private_poster_url"),
                ),
                default=F("anime__poster_url"),
                output_field=CharField(max_length=1000),
            ),
            effective_poster_image=Case(
                When(
                    metadata_initialized=True,
                    then=F("private_poster_image"),
                ),
                default=F("anime__poster_image"),
                output_field=CharField(max_length=255),
            ),
        )
        .order_by(F("personal_score").desc(nulls_last=True), "-updated_at", "pk")
    )

    private_movie = Q(
        user__anime_records__metadata_initialized=True,
    ) & (
        Q(user__anime_records__private_chinese_title__icontains="剧场版")
        | Q(user__anime_records__private_base_tags__icontains="剧场版")
    )
    shared_movie = Q(
        user__anime_records__metadata_initialized=False,
    ) & (
        Q(user__anime_records__anime__chinese_title__icontains="剧场版")
        | Q(user__anime_records__anime__base_tags__icontains="剧场版")
    )
    private_ova = Q(
        user__anime_records__metadata_initialized=True,
    ) & (
        Q(user__anime_records__private_chinese_title__icontains="OVA")
        | Q(user__anime_records__private_base_tags__icontains="OVA")
    )
    shared_ova = Q(
        user__anime_records__metadata_initialized=False,
    ) & (
        Q(user__anime_records__anime__chinese_title__icontains="OVA")
        | Q(user__anime_records__anime__base_tags__icontains="OVA")
    )
    private_short = Q(
        user__anime_records__metadata_initialized=True,
        user__anime_records__private_base_tags__icontains="泡面番",
    )
    shared_short = Q(
        user__anime_records__metadata_initialized=False,
        user__anime_records__anime__base_tags__icontains="泡面番",
    )

    annotations = {
        "completed_count": Count(
            "user__anime_records",
            filter=Q(
                user__anime_records__watch_status=(
                    UserAnimeRecord.WatchStatus.COMPLETED
                )
            ),
        ),
        "average_score": Avg(
            "user__anime_records__personal_score",
            output_field=DecimalField(max_digits=4, decimal_places=2),
        ),
        "movie_count": Count(
            "user__anime_records",
            filter=private_movie | shared_movie,
        ),
        "ova_count": Count(
            "user__anime_records",
            filter=private_ova | shared_ova,
        ),
        "short_count": Count(
            "user__anime_records",
            filter=private_short | shared_short,
        ),
        "masterpiece_count": Count(
            "user__anime_records",
            filter=Q(user__anime_records__personal_score__gte=F('_rating_min'), user__anime_records__personal_score__lte=F('_rating_max')),
        ),
        "_ranking_masterpiece_count": Count("user__anime_records", filter=Q(user__anime_records__personal_score__gte=9.5)),
    }
    for rank in range(1, 4):
        offset = rank - 1
        annotations[f"top_poster_url_{rank}"] = Subquery(
            records.values("effective_poster_url")[offset:rank],
            output_field=CharField(max_length=1000),
        )
        annotations[f"top_poster_image_{rank}"] = Subquery(
            records.values("effective_poster_image")[offset:rank],
            output_field=CharField(max_length=255),
        )

    return (
        UserProfile.objects.filter(
            is_public=True,
            public_status=UserProfile.PublicStatus.APPROVED,
        )
        .select_related("user")
        .annotate(
            _rating_min=Coalesce(Cast(KeyTextTransform('min', KeyTransform('statistics', 'rating_preferences')), DecimalField(max_digits=3, decimal_places=1)), Value(Decimal('9.5'))),
            _rating_max=Coalesce(Cast(KeyTextTransform('max', KeyTransform('statistics', 'rating_preferences')), DecimalField(max_digits=3, decimal_places=1)), Value(Decimal('10.0'))),
        )
        .annotate(**annotations)
        .order_by("-_ranking_masterpiece_count", "-average_score", "user__username")
    )


class PublicJournalLobbyView(generics.ListAPIView):
    """Anonymous lobby containing compact cards for approved public journals."""

    serializer_class = PublicJournalLobbySerializer
    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()

    def get_queryset(self):
        queryset = _public_journal_profiles()
        search_query = self.request.query_params.get("search", "").strip()
        if search_query:
            queryset = queryset.filter(
                Q(nickname__icontains=search_query)
                | Q(user__username__icontains=search_query)
            )
        return queryset


class PublicJournalDetailView(generics.ListAPIView):
    """Anonymous paginated records for one explicitly public journal."""

    serializer_class = UserAnimeRecordSerializer
    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()
    pagination_class = UserAnimeRecordPagination

    def get_serializer_context(self):
        return {**super().get_serializer_context(), 'public_sources': True}

    def get_profile(self):
        if not hasattr(self, "_public_profile"):
            self._public_profile = generics.get_object_or_404(
                UserProfile.objects.select_related("user"),
                user__username=self.kwargs["username"],
                is_public=True,
                public_status=UserProfile.PublicStatus.APPROVED,
            )
        return self._public_profile

    def get_base_queryset(self):
        profile = self.get_profile()
        return (
            UserAnimeRecord.objects.filter(user=profile.user)
            .select_related("user", "anime", "recommendation_identity__catalog_anime", "identity_override__target")
            .prefetch_related("tag_preferences")
        )

    def get_queryset(self):
        profile = self.get_profile()
        queryset = _apply_record_filters(
            self.get_base_queryset(),
            self.request,
            filter_owner=profile.user,
        )
        return _order_record_queryset(
            queryset,
            self.request.query_params.get("sort", "date-desc"),
        )


class PublicJournalStatsView(APIView):
    """Aggregate cards for one public journal without exposing private access."""

    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()

    def get(self, request, username):
        profile = generics.get_object_or_404(
            UserProfile.objects.select_related("user"),
            user__username=username,
            is_public=True,
            public_status=UserProfile.PublicStatus.APPROVED,
        )
        queryset = (
            UserAnimeRecord.objects.filter(user=profile.user)
            .select_related("user", "anime")
        )
        return Response(_build_record_stats(queryset, owner=profile.user))


class PublicJournalFilterOptionsView(APIView):
    """Tags and years required by the shared Dashboard filter controls."""

    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()

    def get(self, request, username):
        profile = generics.get_object_or_404(
            UserProfile.objects.select_related("user"),
            user__username=username,
            is_public=True,
            public_status=UserProfile.PublicStatus.APPROVED,
        )
        queryset = UserAnimeRecord.objects.filter(user=profile.user).select_related(
            "anime",
        )
        return Response(_build_shared_journal_filter_options(queryset, profile.user))


class ChangePasswordView(APIView):
    """Change the authenticated user's password after checking the old one."""

    permission_classes = (permissions.IsAuthenticated,)

    def post(self, request):
        serializer = ChangePasswordSerializer(
            data=request.data,
            context={"request": request},
        )
        serializer.is_valid(raise_exception=True)
        request.user.set_password(serializer.validated_data["new_password"])
        request.user.save(update_fields=("password",))
        return Response({"detail": "密码修改成功，请使用新密码重新登录。"})


class CurrentUserAccountView(APIView):
    """Permanently delete the authenticated user and all private data."""

    permission_classes = (permissions.IsAuthenticated,)

    @transaction.atomic
    def delete(self, request):
        serializer = AccountDeletionSerializer(
            data=request.data,
            context={"request": request},
        )
        serializer.is_valid(raise_exception=True)

        user = request.user
        profile = UserProfile.objects.filter(user=user).first()
        avatar_name = profile.avatar.name if profile and profile.avatar else ""
        avatar_storage = profile.avatar.storage if avatar_name else None

        # Account deletion must remove private rows without treating every record
        # as an individual showcase-library deletion.
        from .signals import suppress_showcase_cleanup

        with suppress_showcase_cleanup():
            user.delete()

        if avatar_name and avatar_storage:
            transaction.on_commit(
                lambda: avatar_storage.delete(avatar_name),
                robust=True,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)


class UserJournalExportView(APIView):
    """Download the authenticated user's journal without internal identifiers."""

    permission_classes = (permissions.IsAuthenticated,)

    @transaction.atomic
    def get(self, request):
        from . import curations
        from recommendations import creator_follows
        curations.lock_owner(request.user)
        records = (
            UserAnimeRecord.objects.filter(user=request.user)
            .select_for_update(of=('self',))
            .select_related("anime", "recommendation_identity__catalog_anime", "identity_override__target")
            .prefetch_related("tag_preferences", "watch_rounds", "watch_events", "watch_plan")
            .order_by("pk")
        )
        exported_records = []
        from recommendations.resolution import resolved_records
        from recommendations.binding import export_reference
        from recommendations.identity_management import export_correction
        try:
            with transaction.atomic():
                identity_rows = {row['pk']: row for row in resolved_records(request.user)}
        except DatabaseError:
            logger.warning('Optional identity references unavailable during export')
            identity_rows = {}
        records = list(records)
        record_refs = {row.pk: f'r{index}' for index, row in enumerate(records)}
        for record in records:
            from .watch_history import export_history
            from .watch_plans import plan_data
            serialized_record = UserAnimeRecordSerializer(
                record,
                context={"request": request},
            ).data
            anime_data = dict(serialized_record["anime"])
            # Match the display contract: persisted artwork is the actual cover,
            # while poster_url may still contain an old upstream fallback.
            poster_url = anime_data["poster_image"] or anime_data["poster_url"]

            exported_records.append(
                {
                    'record_ref': record_refs[record.pk],
                    "anime": {
                        "identity_reference": None if getattr(getattr(record, "identity_override", None), "enabled", False) else export_reference(request.user, identity_rows.get(record.pk)),
                        "identity_correction": export_correction(request.user, record),
                        "chinese_title": anime_data["chinese_title"],
                        "japanese_title": anime_data["japanese_title"],
                        "airing_period": anime_data["airing_period"],
                        "studio": anime_data["studio"],
                        "episodes": anime_data["episodes"],
                        "description": anime_data["description"],
                        "poster_url": poster_url,
                        "baike_url": anime_data["baike_url"],
                        "bangumi_url": anime_data['bangumi_url'],
                        "base_tags": anime_data["base_tags"],
                        "tag_colors": anime_data["tag_colors"],
                    },
                    "personal_score": (
                        str(record.personal_score)
                        if record.personal_score is not None
                        else None
                    ),
                    "watch_status": record.watch_status,
                    "watched_eps": record.watched_eps,
                    "total_eps": record.total_eps,
                    "review": record.review,
                    "custom_tags": record.custom_tags,
                    "watch_history": export_history(record),
                    "watch_plan": plan_data(getattr(record, 'watch_plan', None)),
                }
            )

        payload = {
            "format": "anime-journal",
            "rating_preferences": normalized_rating_preferences(UserProfile.objects.filter(user=request.user).values_list("rating_preferences", flat=True).first()),
            "version": 2,
            "exported_at": timezone.now().isoformat(),
            "records": exported_records,
            'curations': curations.export_backup(request.user, record_refs),
            'creator_follows': creator_follows.export_backup(request.user),
        }
        content = json.dumps(payload, ensure_ascii=False, indent=2)
        filename = timezone.localdate().strftime("anime-journal-%Y%m%d.json")
        response = HttpResponse(
            content,
            content_type="application/json; charset=utf-8",
        )
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        response['Cache-Control'] = 'private, no-store'
        response['Vary'] = 'Authorization, Cookie'
        return response


class UserJournalImportView(APIView):
    """Atomically replace the authenticated user's journal from portable JSON."""

    permission_classes = (permissions.IsAuthenticated,)
    parser_classes = (
        parsers.JSONParser,
        parsers.FormParser,
        parsers.MultiPartParser,
    )
    max_file_size = 5 * 1024 * 1024

    def _read_payload(self, request):
        uploaded_file = request.FILES.get("file")
        if uploaded_file is not None:
            if uploaded_file.size > self.max_file_size:
                raise ValueError("JSON 文件不能超过 5MB。")
            try:
                return json.loads(uploaded_file.read().decode("utf-8-sig"))
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                raise ValueError("上传的文件不是有效的 UTF-8 JSON 文件。") from error

        payload = request.data
        if isinstance(payload, dict) and isinstance(payload.get("data"), str):
            try:
                return json.loads(payload["data"])
            except json.JSONDecodeError as error:
                raise ValueError("提交的数据不是有效的 JSON。") from error
        return payload

    def post(self, request):
        try:
            payload = self._read_payload(request)
        except ValueError as error:
            return Response(
                {"detail": str(error)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if isinstance(payload, list):
            record_data = payload
        elif isinstance(payload, dict):
            record_data = payload.get("records")
        else:
            record_data = None

        if not isinstance(record_data, list):
            return Response(
                {"detail": "JSON 顶层必须是记录数组，或包含 records 数组。"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if len(record_data) > settings.USER_ANIME_RECORD_LIMIT:
            return Response(
                {"detail": "您的追番记录已达到容量上限"},
                status=status.HTTP_403_FORBIDDEN,
            )

        imported_rating = payload.get('rating_preferences') if isinstance(payload, dict) and 'rating_preferences' in payload else None
        if isinstance(payload, dict) and 'rating_preferences' in payload:
            try:
                validate_rating_preferences(imported_rating)
            except DjangoValidationError as error:
                return Response({'rating_preferences': error.messages}, status=400)

        serializer = JournalRecordImportSerializer(data=record_data, many=True)
        serializer.is_valid(raise_exception=True)
        validated_records = serializer.validated_data
        from . import curations
        curation_backup = curations.validate_backup(payload.get('curations', curations.MISSING) if isinstance(payload, dict) else curations.MISSING, validated_records)
        from recommendations import creator_follows
        follow_backup = creator_follows.validate_backup(payload.get('creator_follows', curations.MISSING) if isinstance(payload, dict) else curations.MISSING)

        anime_keys = [
            (
                item["anime"]["chinese_title"],
                item["anime"]["japanese_title"],
                item["anime"]["airing_period"],
            )
            for item in validated_records
        ]
        if len(anime_keys) != len(set(anime_keys)):
            return Response(
                {"detail": "导入文件中包含重复的番剧记录。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            with transaction.atomic():
                get_user_model().objects.select_for_update().get(pk=request.user.pk)
                from .journal_restore import restore_preview, valid_restore_token
                list(UserAnimeRecord.objects.select_for_update().filter(user=request.user).order_by('pk').values_list('pk', flat=True))
                list(UserProfile.objects.select_for_update().filter(user=request.user).values_list('pk', flat=True))
                from .watch_plans import lock_queue, plan_data, restore_plan, bump
                plan_queue = lock_queue(request.user.pk)
                if request.query_params.get('preview') == 'true':
                    return Response(restore_preview(request.user, validated_records, imported_rating, curation_backup, follow_backup), headers={'Cache-Control': 'private, no-store'})
                confirmation = request.data.get('confirmation_token') if hasattr(request.data, 'get') else None
                if request.query_params.get('confirm') == 'true' and not confirmation:
                    raise DRFValidationError('请先预览恢复影响并确认。')
                if confirmation and not valid_restore_token(confirmation, request.user, validated_records, imported_rating, curation_backup, follow_backup):
                    return Response({'detail': '手账或文件已变化，或确认已过期。请重新预览后再恢复。'}, status=409)
                curation_restore = curations.prepare_restore(request.user, validated_records, curation_backup)
                # Whole restore rebuilds private row IDs. Invalidate any old
                # prepared import before it can later apply to rebuilt records.
                from .models import JournalImportPlan, JournalPosterJob
                from django.db.models import F
                JournalImportPlan.objects.filter(user=request.user).update(status='invalid',paused=True,draft=[],pending={},revision=F('revision')+1)
                JournalPosterJob.objects.filter(user=request.user,state__in=('pending','processing','failed')).update(state='skipped',error_code='removed',claim_id=None,lease_until=None)
                from .watch_history import export_history, restore_history, observe_change, record_state
                previous_history = {}
                previous_by_key = {}
                previous_plans = {}
                from recommendations.identity_management import export_correction, restore_correction
                corrections_by_key = {}
                plans_by_key = {}
                for previous in UserAnimeRecord.objects.select_for_update(of=('self',)).filter(user=request.user).order_by('pk').select_related('anime', 'identity_override__target').prefetch_related('watch_rounds', 'watch_events', 'watch_plan'):
                    saved = (export_history(previous), record_state(previous))
                    previous_history[previous.anime_id] = saved
                    metadata = previous.effective_anime_metadata()
                    key = tuple(metadata[field] for field in ('chinese_title', 'japanese_title', 'airing_period'))
                    previous_by_key[key] = None if key in previous_by_key else saved
                    corrections_by_key[key] = None if key in corrections_by_key else (export_correction(request.user, previous),)
                    previous_plan = plan_data(getattr(previous, 'watch_plan', None))
                    previous_plans[previous.anime_id] = previous_plan
                    plans_by_key[key] = None if key in plans_by_key else (previous_plan,)
                if imported_rating is not None:
                    profile, _ = UserProfile.objects.select_for_update().get_or_create(user=request.user)
                    profile.rating_preferences = imported_rating
                    profile.rating_revision += 1
                    profile.save(update_fields=['rating_preferences', 'rating_revision'])
                replacement_records = []
                identity_references = []
                identity_corrections = []
                private_colors_by_anime_id = {}
                histories_by_anime_id = {}
                plans_by_anime_id = {}
                for item in validated_records:
                    anime_data = dict(item["anime"])
                    identity_references.append(anime_data.pop('identity_reference', None))
                    correction_supplied = 'identity_correction' in anime_data
                    correction = anime_data.pop('identity_correction', None)
                    source_url = anime_data.pop('bangumi_url', '')
                    private_tag_colors = anime_data.pop("tag_colors", {})
                    lookup = {
                        "chinese_title": anime_data.pop("chinese_title"),
                        "japanese_title": anime_data.pop("japanese_title"),
                        "airing_period": anime_data.pop("airing_period"),
                    }
                    private_metadata = {**lookup, **anime_data}
                    anime, _created = Anime.objects.get_or_create(
                        **lookup,
                        defaults=anime_data,
                    )
                    key = tuple(lookup[field] for field in ('chinese_title', 'japanese_title', 'airing_period'))
                    if not correction_supplied:
                        if key in corrections_by_key and corrections_by_key[key] is None:
                            raise DRFValidationError('旧备份对应多个私人记录，无法明确保留关联更正。')
                        saved_correction = corrections_by_key.get(key)
                        correction = saved_correction[0] if saved_correction else None
                    identity_corrections.append(correction)
                    if 'watch_history' not in item and key in previous_by_key and previous_by_key[key] is None:
                        raise DRFValidationError('旧备份中的作品对应多个私人记录，无法明确保留历程，请先使用完整新版备份。')
                    histories_by_anime_id[anime.pk] = (item.get('watch_history'), previous_by_key.get(key) or previous_history.get(anime.pk))
                    if 'watch_plan' in item:
                        plans_by_anime_id[anime.pk] = item['watch_plan']
                    else:
                        if key in plans_by_key and plans_by_key[key] is None:
                            raise DRFValidationError('旧备份中的作品对应多个私人记录，无法明确保留观看计划。')
                        saved_plan = plans_by_key.get(key)
                        plans_by_anime_id[anime.pk] = saved_plan[0] if saved_plan else previous_plans.get(anime.pk)
                    replacement_records.append(
                        UserAnimeRecord(
                            user=request.user,
                            anime=anime,
                            personal_score=item["personal_score"],
                            watch_status=item["watch_status"],
                            watched_eps=item["watched_eps"],
                            total_eps=item["total_eps"],
                            review=item["review"],
                            custom_tags=item["custom_tags"],
                            metadata_initialized=True,
                            private_chinese_title=private_metadata["chinese_title"],
                            private_japanese_title=private_metadata["japanese_title"],
                            private_airing_period=private_metadata["airing_period"],
                            private_studio=private_metadata.get("studio", ""),
                            private_episodes=private_metadata.get("episodes", ""),
                            private_description=private_metadata.get("description", ""),
                            private_poster_url=private_metadata.get("poster_url", ""),
                            private_baike_url=private_metadata.get("baike_url", ""),
                            private_bangumi_url=source_url,
                            private_base_tags=private_metadata.get("base_tags", []),
                        )
                    )
                    private_colors_by_anime_id[anime.pk] = private_tag_colors

                # Replacing a showcase owner's private journal must not make the
                # intermediate empty state delete shared Anime rows.
                from .signals import suppress_showcase_cleanup

                with suppress_showcase_cleanup():
                    # Preserve curation identities/reasons before replacing record PKs.
                    curations.CurationEntry.objects.filter(collection__library__user=request.user).update(record=None)
                    # Delete the newly introduced child rows explicitly before
                    # replacing records. This keeps SQLite's deferred foreign-key
                    # checks valid even when a long-running development server
                    # loaded the old relationship graph before the migration.
                    UserAnimeTag.objects.filter(
                        record__user=request.user,
                    ).delete()
                    UserAnimeRecord.objects.filter(user=request.user).delete()
                    UserAnimeRecord.objects.bulk_create(replacement_records)
                    curations.apply_restore(request.user, curation_restore, replacement_records, curation_backup is not curations.MISSING)
                    creator_follows.apply_restore(request.user, follow_backup)
                    for restored in replacement_records:
                        supplied, previous = histories_by_anime_id[restored.anime_id]
                        if supplied is not None:
                            restore_history(restored, supplied)
                        elif previous is not None:
                            history, old_state = previous
                            restore_history(restored, history)
                            if history['rounds'] and old_state != record_state(restored):
                                from types import SimpleNamespace
                                before = SimpleNamespace(pk=restored.pk, watch_rounds=restored.watch_rounds, **old_state)
                                observe_change(before, restored)
                                restored.watch_events.filter(revision=restored.watch_revision).update(source='backup_restore')
                    if plan_queue is not None or any(value is not None for value in plans_by_anime_id.values()):
                        plan_queue = plan_queue or lock_queue(request.user.pk, create=True)
                        for restored in replacement_records:
                            restore_plan(restored, plan_queue, plans_by_anime_id[restored.anime_id])
                        bump(plan_queue)
                    # Validate signed references, otherwise use conservative local matching.
                    # No arbitrary client-provided ID is copied into the public library.
                    from recommendations.binding import import_links_best_effort
                    for restored, correction in zip(replacement_records, identity_corrections):
                        restore_correction(request.user, restored, correction)
                    import_links_best_effort(request.user, replacement_records, [None if correction else reference for correction, reference in zip(identity_corrections, identity_references)])
                created_records = UserAnimeRecord.objects.filter(
                    user=request.user,
                    anime_id__in=private_colors_by_anime_id,
                )
                UserAnimeTag.objects.bulk_create(
                    [
                        UserAnimeTag(record=record, name=name, color=color)
                        for record in created_records
                        for name, color in private_colors_by_anime_id[
                            record.anime_id
                        ].items()
                    ]
                )
        except DRFValidationError:
            raise
        except Exception:
            logger.exception(
                "Journal import failed for user %s; transaction rolled back.",
                request.user.pk,
            )
            return Response(
                {"detail": "导入失败，原有手账数据已完整保留。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {
                "detail": "手账数据导入成功。",
                "imported_count": len(replacement_records),
            },
            status=status.HTTP_200_OK,
        )


@method_decorator(never_cache, name="dispatch")
class AnimeViewSet(PublicContentResponseMixin, viewsets.ModelViewSet):
    """Public reads/creates; only superusers may mutate shared library rows."""

    serializer_class = AnimeSerializer
    parser_classes = (parsers.JSONParser, parsers.FormParser, parsers.MultiPartParser)
    filter_backends = ()

    def get_queryset(self):
        queryset = filter_publication_content(Anime.objects.filter(is_active=True))
        search = self.request.query_params.get("search", "").strip()
        if search:
            search_query = Q()
            for value in _search_variants(search):
                search_query |= Q(chinese_title__icontains=value)
                search_query |= Q(japanese_title__icontains=value)
                search_query |= Q(studio__icontains=value)
                search_query |= Q(airing_period__icontains=value)
                search_query |= Q(description__icontains=value)
            queryset = queryset.filter(search_query)
        user = self.request.user
        if user.is_authenticated:
            queryset = queryset.annotate(
                is_added=Exists(
                    UserAnimeRecord.objects.filter(
                        user=user,
                        anime_id=OuterRef("pk"),
                    )
                )
            )
        else:
            queryset = queryset.annotate(
                is_added=Value(False, output_field=BooleanField()),
            )

        valid_period = Q(airing_period__regex=r"^\d{4}-(1|4|7|10)$")
        return queryset.annotate(
            _airing_year=Case(
                When(
                    valid_period,
                    then=Cast(Substr("airing_period", 1, 4), IntegerField()),
                ),
                default=Value(-1),
                output_field=IntegerField(),
            ),
            _airing_month=Case(
                When(
                    valid_period,
                    then=Cast(Substr("airing_period", 6), IntegerField()),
                ),
                default=Value(-1),
                output_field=IntegerField(),
            ),
        ).order_by("-_airing_year", "-_airing_month", "chinese_title", "pk")

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [permissions.AllowAny()]
        if self.request.method == "POST":
            return [permissions.IsAuthenticated()]
        return [IsSuperUser()]


@method_decorator(never_cache, name="dispatch")
class PublicShowcaseViewSet(PublicContentResponseMixin, viewsets.ReadOnlyModelViewSet):
    """Public homepage data backed by the configured owner's private journal."""

    serializer_class = UserAnimeRecordSerializer
    permission_classes = (permissions.AllowAny,)
    pagination_class = UserAnimeRecordPagination

    def get_serializer_context(self):
        return {**super().get_serializer_context(), 'public_sources': True}

    def _base_queryset(self):
        return (
            filter_publication_content(UserAnimeRecord.objects.filter(
                user__username=settings.PUBLIC_SHOWCASE_USERNAME,
                anime__is_active=True,
            ), 'anime__bgm_id')
            .select_related("user", "anime", "recommendation_identity__catalog_anime", "identity_override__target")
            .prefetch_related("tag_preferences")
        )

    def get_queryset(self):
        base = self._base_queryset()
        ids = self.request.query_params.get('record_ids', '')
        if ids:
            if len(ids) > 35 or not re.fullmatch(r'[1-9]\d{0,9}(,[1-9]\d{0,9}){0,2}', ids):
                raise DRFValidationError('首页选页范围不正确。')
            base = base.filter(pk__in=[int(value) for value in ids.split(',')])
        queryset = _apply_record_filters(
            base,
            self.request,
            filter_owner=get_user_model().objects.filter(
                username=settings.PUBLIC_SHOWCASE_USERNAME,
            ).first(),
        )
        return _order_record_queryset(
            queryset,
            self.request.query_params.get("sort", "date-desc"),
        )

    @action(detail=False, methods=("get",), url_path="stats")
    def stats(self, request):
        """Return aggregate showcase statistics independent of pagination."""

        return Response(_build_record_stats(self._base_queryset(), owner=get_user_model().objects.filter(username=settings.PUBLIC_SHOWCASE_USERNAME).first()))

    @action(detail=False, methods=("get",), url_path="filter-options")
    def filter_options(self, request):
        return Response(_build_filter_options(self._base_queryset()))


class PublicShowcaseProfileView(generics.RetrieveAPIView):
    """Expose the configured showcase owner's display name and avatar only."""

    serializer_class = PublicUserProfileSerializer
    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()

    def get_object(self):
        return generics.get_object_or_404(
            UserProfile.objects.select_related("user"),
            user__username=settings.PUBLIC_SHOWCASE_USERNAME,
        )


class PublicShowcaseQuickFilterViewSet(viewsets.ReadOnlyModelViewSet):
    """Read-only quick filters configured by the public showcase owner."""

    serializer_class = UserQuickFilterSerializer
    permission_classes = (permissions.AllowAny,)

    def get_queryset(self):
        return UserQuickFilter.objects.filter(
            user__username=settings.PUBLIC_SHOWCASE_USERNAME, plan_state='any', plan_priority__isnull=True,
        )


class UserAnimeRecordViewSet(viewsets.ModelViewSet):
    """Authenticated user's private anime tracking records."""

    serializer_class = UserAnimeRecordSerializer
    permission_classes = (permissions.IsAuthenticated,)
    pagination_class = UserAnimeRecordPagination

    def get_serializer_context(self):
        return {**super().get_serializer_context(), 'private_plans': True}

    @action(detail=False, methods=("get",), url_path="showcase-publication")
    def showcase_publication(self, request):
        if set(request.query_params) - {"page"} or any(
            len(request.query_params.getlist(key)) != 1 for key in request.query_params
        ) or not re.fullmatch(r"[1-9]\d{0,5}", request.query_params.get("page", "1")):
            raise DRFValidationError("只接受一个有效 page 参数。")
        can_publish = request.user.username == settings.PUBLIC_SHOWCASE_USERNAME
        if not can_publish:
            return Response({"contract_version": PUBLICATION_CONTRACT, "can_publish": False,
                "count": 0, "results": [], "next_page": None}, headers={"Cache-Control": "private, no-store", "Vary": "Authorization, Cookie"})
        query = UserAnimeRecord.objects.filter(user=request.user, anime__is_active=False).select_related("anime").only(
            "pk", "user_id", "anime_id", "updated_at", "metadata_initialized", "private_chinese_title",
            "private_japanese_title", "private_airing_period", "anime__id", "anime__bgm_id", "anime__chinese_title",
            "anime__japanese_title", "anime__airing_period", "anime__is_active", "anime__hidden_reason", "anime__updated_at",
        ).order_by("pk")
        count, page = query.count(), int(request.query_params.get("page", "1"))
        offset = (page - 1) * 12
        return Response({"contract_version": PUBLICATION_CONTRACT, "can_publish": True, "count": count,
            "results": publication_candidates(query[offset:offset + 12]),
            "next_page": page + 1 if offset + 12 < count else None}, headers={"Cache-Control": "private, no-store", "Vary": "Authorization, Cookie"})

    @action(detail=True, methods=("post",), url_path="publish-showcase")
    def publish_showcase(self, request, pk=None):
        if request.query_params or not isinstance(request.data, dict) or set(request.data) != {"ticket", "confirm_publication"}:
            raise DRFValidationError("只接受公开确认和服务端签发的 ticket。")
        if request.data["confirm_publication"] is not True or not isinstance(request.data["ticket"], str) or len(request.data["ticket"]) > 4096:
            raise DRFValidationError("请明确确认将本作品公开。")
        if not re.fullmatch(r"[1-9]\d{0,18}", str(pk)) or int(pk) > 9223372036854775807:
            raise DRFValidationError("记录身份无效。")
        return Response(confirm_showcase_publication(user=request.user, record_id=int(pk), ticket=request.data["ticket"]),
            headers={"Cache-Control": "private, no-store", "Vary": "Authorization, Cookie"})

    def _lock_user_and_enforce_quota(self):
        """Serialize creates per user and reject records beyond the quota."""

        get_user_model().objects.select_for_update().get(pk=self.request.user.pk)
        record_count = UserAnimeRecord.objects.filter(
            user=self.request.user,
        ).count()
        if record_count >= settings.USER_ANIME_RECORD_LIMIT:
            raise PermissionDenied("您的追番记录已达到容量上限")

    def _base_queryset(self):
        if not self.request.user.is_authenticated:
            return UserAnimeRecord.objects.none()

        return (
            UserAnimeRecord.objects.filter(user=self.request.user)
            .select_related("user", "anime", "recommendation_identity__catalog_anime", "identity_override__target")
            .prefetch_related("tag_preferences", "watch_plan")
        )

    def get_queryset(self):
        queryset = _apply_record_filters(
            self._base_queryset(),
            self.request,
            filter_owner=self.request.user, private_plans=True,
        )
        if self.request.method in ('PATCH', 'PUT'):
            queryset = queryset.select_for_update(of=('self',))
        return _order_record_queryset(
            queryset,
            self.request.query_params.get("sort", "date-desc"),
        )

    @transaction.atomic
    def update(self, request, *args, **kwargs):
        return super().update(request, *args, **kwargs)

    @transaction.atomic
    def destroy(self, request, *args, **kwargs):
        # Same owner-first lock as curation commands and whole-journal restore.
        get_user_model().objects.select_for_update().get(pk=request.user.pk)
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=('get', 'post'), url_path='watch-history')
    @transaction.atomic
    def watch_history(self, request, pk=None):
        from .watch_history import EVENT_GROUPS, execute, read_history
        record = generics.get_object_or_404(self._base_queryset().select_for_update(of=('self',)), pk=pk)
        if request.method == 'POST':
            history = execute(record.pk, request.user, request.data)
            record.refresh_from_db()
            history['record'] = self.get_serializer(record).data
            return Response(history, headers={'Cache-Control': 'private, no-store', 'Vary': 'Authorization, Cookie'})
        try:
            page = int(request.query_params.get('page', 1))
            size = int(request.query_params.get('page_size', 20))
            if page < 1 or not 1 <= size <= 100: raise ValueError()
        except (ValueError, TypeError):
            raise DRFValidationError('历程分页参数无效。')
        category = request.query_params.get('category', 'all')
        compact = request.query_params.get('compact', 'false')
        if category not in EVENT_GROUPS or compact not in ('true', 'false'):
            raise DRFValidationError('历程筛选参数无效。')
        return Response(read_history(record, page, size, category, compact == 'true'), headers={'Cache-Control': 'private, no-store', 'Vary': 'Authorization, Cookie'})

    @action(detail=False, methods=("get",), url_path="stats")
    def stats(self, request):
        """Return this user's aggregate statistics independent of pagination."""

        return Response(_build_record_stats(self._base_queryset(), owner=request.user))

    @action(detail=False, methods=("get",), url_path="filter-options")
    def filter_options(self, request):
        return Response(_build_filter_options(self._base_queryset()))

    @action(detail=True, methods=("patch",), url_path="progress")
    @transaction.atomic
    def progress(self, request, pk=None):
        """Atomically increment one private watching-progress value."""

        record = generics.get_object_or_404(
            # Identity joins may be nullable; only the private record needs a write lock.
            self._base_queryset().select_for_update(of=('self',)),
            pk=pk,
        )
        if record.watch_status != UserAnimeRecord.WatchStatus.WATCHING:
            return Response(
                {"detail": "只有标记为在看的番剧才能快捷更新进度。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        increment = request.data.get("increment", 1)
        try:
            increment = int(increment)
        except (TypeError, ValueError):
            return Response(
                {"increment": "increment 必须是整数。"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if increment != 1:
            return Response(
                {"increment": "快捷更新一次只能增加 1 集。"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if record.total_eps > 0 and record.watched_eps >= record.total_eps:
            return Response(
                {"detail": "观看进度已经达到总集数。"},
                status=status.HTTP_409_CONFLICT,
            )

        record.watched_eps += 1
        record.save(update_fields=("watched_eps", "updated_at"))
        serialized = dict(self.get_serializer(record).data)
        serialized["suggest_completed"] = (
            record.total_eps > 0 and record.watched_eps == record.total_eps
        )
        return Response(serialized)

    def perform_create(self, serializer):
        record = serializer.save(user=self.request.user)
        initialize_record_tag_colors(
            record=record,
            user=self.request.user,
        )
        from recommendations.binding import try_auto_link
        try_auto_link(record)
        publish_new_showcase_record(record=record, created=True)

    @transaction.atomic
    def perform_destroy(self, instance):
        """Delete featured snapshots derived from this private record as well."""

        FeaturedSubmission.objects.filter(
            user=self.request.user,
            source_anime=instance.anime,
        ).delete()
        instance.delete()

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        """Create through the standard endpoint without exceeding the quota."""

        self._lock_user_and_enforce_quota()
        return super().create(request, *args, **kwargs)

    @action(
        detail=False,
        methods=("post",),
        url_path="add",
        parser_classes=(parsers.JSONParser, parsers.FormParser, parsers.MultiPartParser),
    )
    @transaction.atomic
    def add(self, request):
        """Link an existing anime or create a new anime and record atomically."""

        self._lock_user_and_enforce_quota()

        input_serializer = UserAnimeRecordAddSerializer(
            data=request.data,
            context=self.get_serializer_context(),
        )
        input_serializer.is_valid(raise_exception=True)
        record = input_serializer.save()
        from recommendations.binding import try_auto_link
        try_auto_link(record)
        validate_record_source(record, record.private_bangumi_url)
        output_serializer = UserAnimeRecordSerializer(
            record,
            context=self.get_serializer_context(),
        )
        return Response(output_serializer.data, status=status.HTTP_201_CREATED)

    @action(
        detail=True,
        methods=("patch",),
        url_path="details",
        parser_classes=(parsers.JSONParser, parsers.FormParser, parsers.MultiPartParser),
    )
    @transaction.atomic
    def update_details(self, request, pk=None):
        """Update only this user's isolated metadata snapshot and private record."""

        # Identity binding later in this transaction uses owner -> record locks.
        # Keep that order compatible with import and recommendation want.
        get_user_model().objects.select_for_update().get(pk=request.user.pk)
        record = self.get_object()
        anime_payload = request.data.get("anime", {})
        if isinstance(anime_payload, str):
            try:
                anime_payload = json.loads(anime_payload)
            except json.JSONDecodeError:
                anime_payload = None
        if not isinstance(anime_payload, dict):
            return Response(
                {"anime": "必须是对象。"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        anime_payload = dict(anime_payload)
        legacy_poster_url = anime_payload.pop("poster", "")
        if legacy_poster_url and not anime_payload.get("poster_url"):
            anime_payload["poster_url"] = legacy_poster_url
        poster_image = request.FILES.get("poster_image")
        incoming_poster_url = anime_payload.get("poster_url", "")
        current_poster_image = (
            record.private_poster_image
            if record.metadata_initialized
            else record.anime.poster_image
        )
        if poster_image is not None:
            anime_payload["poster_image"] = poster_image
        elif current_poster_image and _is_stale_bangumi_proxy_url(
            incoming_poster_url,
        ):
            # A stale frontend form can still contain the pre-import proxy URL.
            # Never let it clear/replace a successfully persisted R2 ImageField.
            anime_payload.pop("poster_url", None)
            anime_payload.pop("poster_image", None)
            logger.info(
                "Ignored stale Bangumi proxy poster for record_id=%s user_id=%s",
                record.pk,
                request.user.pk,
            )
        elif anime_payload.get("poster_url"):
            # URL and uploaded files are mutually exclusive display sources.
            # Explicitly saving a URL switches away from any previous upload.
            anime_payload["poster_image"] = None
        raw_tag_colors = anime_payload.pop("tag_colors", None)
        private_tag_colors = None
        if raw_tag_colors is not None:
            private_tag_colors = JsonStringMapField().run_validation(raw_tag_colors)

        record_payload = request.data.get("record")
        if record_payload is not None:
            if isinstance(record_payload, str):
                try:
                    record_payload = json.loads(record_payload)
                except json.JSONDecodeError:
                    record_payload = None
            if not isinstance(record_payload, dict):
                return Response(
                    {"record": "必须是对象。"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        else:
            record_payload = {
                key: value
                for key, value in request.data.items()
                if key not in {"anime", "poster_image"}
            }
        anime_serializer = PrivateAnimeMetadataSerializer(
            record.anime,
            data=anime_payload,
            partial=True,
            context=self.get_serializer_context(),
        )
        record_serializer = self.get_serializer(
            record,
            data=record_payload,
            partial=True,
        )
        anime_serializer.is_valid(raise_exception=True)
        record_serializer.is_valid(raise_exception=True)
        if 'bangumi_url' in anime_serializer.validated_data:
            anime_serializer.validated_data['bangumi_url'] = validate_record_source(record, anime_serializer.validated_data['bangumi_url'])

        metadata_field_map = {
            "chinese_title": "private_chinese_title",
            "japanese_title": "private_japanese_title",
            "airing_period": "private_airing_period",
            "studio": "private_studio",
            "episodes": "private_episodes",
            "description": "private_description",
            "poster_url": "private_poster_url",
            "poster_image": "private_poster_image",
            "baike_url": "private_baike_url",
            "bangumi_url": "private_bangumi_url",
            "base_tags": "private_base_tags",
        }
        for source_field, target_field in metadata_field_map.items():
            if source_field in anime_serializer.validated_data:
                setattr(
                    record,
                    target_field,
                    anime_serializer.validated_data[source_field],
                )
        record.metadata_initialized = True
        record_serializer.save()
        if private_tag_colors is not None:
            replace_record_tag_colors(
                record=record,
                user=request.user,
                colors=private_tag_colors,
            )
        record.refresh_from_db()
        from recommendations.binding import try_auto_link
        try_auto_link(record)
        return Response(self.get_serializer(record).data)


class UserQuickFilterViewSet(QuickFilterOrderMixin, viewsets.ModelViewSet):
    """User-isolated CRUD for reusable tag combinations."""

    serializer_class = UserQuickFilterSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_serializer_context(self):
        return {**super().get_serializer_context(), 'private_plans': True}

    def get_queryset(self):
        return UserQuickFilter.objects.filter(user=self.request.user)

    @action(detail=False, methods=('post',))
    def preview(self, request):
        from types import SimpleNamespace
        serializer = self.get_serializer(data=request.data, context={**self.get_serializer_context(), 'preview': True})
        serializer.is_valid(raise_exception=True)
        records = UserAnimeRecord.objects.filter(user=request.user)
        count = _apply_record_filters(records, SimpleNamespace(query_params={}), request.user,
                                      draft_filter=preview_config(serializer.validated_data), private_plans=True).count()
        return Response({'count': count, 'scope': '本人全手账'}, headers={'Cache-Control': 'private, no-store', 'Vary': 'Authorization, Cookie'})

    def perform_create(self, serializer):
        try:
            super().perform_create(serializer)
        except IntegrityError as exc:
            # Protect against two simultaneous requests racing after serializer
            # validation and hitting the (user, name) database constraint.
            raise DRFValidationError(
                {"name": "该筛选名称已存在，请更换名称或编辑已有组合。"},
            ) from exc


class FeaturedSubmissionViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """User-isolated reads plus the guarded snapshot submission workflow."""

    serializer_class = FeaturedSubmissionSerializer
    permission_classes = (permissions.IsAuthenticated,)
    parser_classes = (parsers.JSONParser, parsers.FormParser, parsers.MultiPartParser)

    def get_queryset(self):
        return FeaturedSubmission.objects.filter(
            user=self.request.user,
        ).select_related("user")

    @action(detail=False, methods=("get",), url_path="state")
    def state(self, request):
        profile, _created = UserProfile.objects.get_or_create(user=request.user)
        actionable_statuses = (
            FeaturedSubmission.AuditStatus.PENDING,
            FeaturedSubmission.AuditStatus.APPROVED,
            FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED,
        )
        submissions = self.get_queryset().filter(
            audit_status__in=actionable_statuses,
        )
        approved_count = submissions.filter(
            audit_status__in=(
                FeaturedSubmission.AuditStatus.APPROVED,
                FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED,
            ),
        ).count()
        return Response(
            {
                "max_featured_limit": profile.max_featured_limit,
                "approved_count": approved_count,
                "is_at_limit": approved_count >= profile.max_featured_limit,
                "submissions": self.get_serializer(submissions, many=True).data,
            }
        )

    @action(
        detail=False,
        methods=("post",),
        url_path="submit",
        parser_classes=(parsers.JSONParser,),
    )
    @transaction.atomic
    def submit(self, request):
        input_serializer = FeaturedSubmissionCreateSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)

        profile, _created = UserProfile.objects.select_for_update().get_or_create(
            user=request.user,
        )
        approved_count = FeaturedSubmission.objects.filter(
            user=request.user,
            audit_status__in=(
                FeaturedSubmission.AuditStatus.APPROVED,
                FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED,
            ),
        ).count()
        if approved_count >= profile.max_featured_limit:
            return Response(
                {"detail": "您已达到精选专栏收录数量上限。"},
                status=status.HTTP_403_FORBIDDEN,
            )

        active_audit_statuses = (
            FeaturedSubmission.AuditStatus.PENDING,
            FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED,
        )
        if FeaturedSubmission.objects.filter(
            user=request.user,
            audit_status__in=active_audit_statuses,
        ).exists():
            return Response(
                {"detail": "您已有正在处理的精选专栏申请，请等待处理完成。"},
                status=status.HTTP_409_CONFLICT,
            )

        record = generics.get_object_or_404(
            UserAnimeRecord.objects.select_related("anime"),
            user=request.user,
            anime_id=input_serializer.validated_data["anime_id"],
        )
        anime = record.anime
        metadata = record.effective_anime_metadata()
        year_match = re.search(
            r"(?:19|20|21)\d{2}",
            metadata["airing_period"] or "",
        )
        from .journal_sources import bangumi_url, confirmed_source_id
        snapshot = FeaturedSubmission(
            user=request.user,
            source_anime=anime,
            source_record=record,
            rating_preferences=normalized_rating_preferences(profile.rating_preferences),
            chinese_title=metadata["chinese_title"],
            japanese_title=metadata["japanese_title"],
            year=int(year_match.group()) if year_match else None,
            airing_period=metadata["airing_period"],
            studio=metadata["studio"],
            episodes=metadata["episodes"],
            description=metadata["description"],
            baike_url=metadata["baike_url"],
            bangumi_url=metadata['bangumi_url'] or bangumi_url(confirmed_source_id(record, private=True)),
            watch_status=record.watch_status,
            score=record.personal_score,
            review=record.review,
            poster_url=metadata["poster_url"],
            tags=list(
                dict.fromkeys(
                    [
                        *(metadata["base_tags"] or []),
                        *(record.custom_tags or []),
                    ]
                )
            ),
            tag_colors=get_record_tag_colors(record),
            audit_status=FeaturedSubmission.AuditStatus.PENDING,
        )
        poster_image = metadata["poster_image"]
        if poster_image:
            poster_image.open("rb")
            try:
                suffix = Path(poster_image.name).suffix.lower()
                snapshot.poster.save(
                    f"{uuid4().hex}{suffix}",
                    ContentFile(poster_image.read()),
                    save=False,
                )
            finally:
                poster_image.close()
        snapshot.save()

        output_serializer = self.get_serializer(
            snapshot,
            context=self.get_serializer_context(),
        )
        return Response(output_serializer.data, status=status.HTTP_201_CREATED)

    @action(
        detail=True,
        methods=("post",),
        url_path="request-removal",
    )
    @transaction.atomic
    def request_removal(self, request, pk=None):
        submission = generics.get_object_or_404(
            FeaturedSubmission.objects.select_for_update(),
            pk=pk,
            user=request.user,
        )
        if submission.audit_status != FeaturedSubmission.AuditStatus.APPROVED:
            return Response(
                {"detail": "只有已收录的精选专栏可以申请撤下。"},
                status=status.HTTP_409_CONFLICT,
            )

        submission.audit_status = FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED
        submission.save(update_fields=("audit_status", "updated_at"))
        return Response(self.get_serializer(submission).data)


class UserNotificationViewSet(viewsets.ModelViewSet):
    """List and mark the current user's notifications as read."""

    serializer_class = UserNotificationSerializer
    permission_classes = (permissions.IsAuthenticated,)
    http_method_names = ("get", "patch", "head", "options")

    def get_queryset(self):
        return UserNotification.objects.filter(user=self.request.user)

    @action(detail=False, methods=("get",), url_path="poll")
    @transaction.atomic
    def poll(self, request):
        # Explicitly opted-in generic creator notices share the existing in-app
        # poll. A rolling migration/public-source outage must not block reviews.
        from recommendations.creator_activity import deliver
        from rest_framework.exceptions import APIException
        from django.db import DatabaseError
        try:
            deliver(request.user)
        except (APIException, DatabaseError):
            pass
        notifications = list(
            UserNotification.objects.select_for_update().filter(
                user=request.user,
                is_read=False,
            )
        )
        payload = self.get_serializer(notifications, many=True).data
        if notifications:
            UserNotification.objects.filter(
                pk__in=[notification.pk for notification in notifications],
                user=request.user,
                is_read=False,
            ).update(is_read=True)
        return Response(payload)


class PublicFeaturedSubmissionViewSet(viewsets.ReadOnlyModelViewSet):
    """Public columns stay visible until an administrator approves removal."""

    serializer_class = PublicFeaturedSubmissionSerializer
    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()

    def get_queryset(self):
        queryset = FeaturedSubmission.objects.filter(
            audit_status__in=(
                FeaturedSubmission.AuditStatus.APPROVED,
                FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED,
            ),
        ).select_related("user", "user__profile")
        search = self.request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(chinese_title__icontains=search)
                | Q(japanese_title__icontains=search)
            )
        return queryset

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        tag = request.query_params.get("tag", "").strip()
        if tag:
            matching_ids = [
                submission_id
                for submission_id, tags in queryset.values_list("pk", "tags")
                if tag in (tags or [])
            ]
            queryset = queryset.filter(pk__in=matching_ids)

        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        return Response(self.get_serializer(queryset, many=True).data)


class FeaturedQuickFilterViewSet(QuickFilterOrderMixin, viewsets.ModelViewSet):
    """Public reads with superuser-only writes for featured quick filters."""

    serializer_class = FeaturedQuickFilterSerializer
    queryset = FeaturedQuickFilter.objects.all()

    def get_permissions(self):
        if self.action == 'order':
            return [IsSuperUser()]
        if self.request.method in permissions.SAFE_METHODS:
            return [permissions.AllowAny()]
        return [IsSuperUser()]

    @action(detail=False, methods=('post',))
    def preview(self, request):
        serializer = self.get_serializer(data=request.data, context={**self.get_serializer_context(), 'preview': True})
        serializer.is_valid(raise_exception=True)
        config = preview_config(serializer.validated_data)
        rows = scalar_filters(FeaturedSubmission.objects.exclude(audit_status=FeaturedSubmission.AuditStatus.REJECTED), config, 'score')
        count = sum(matches_metadata(config, tags=row.tags, title=row.chinese_title, japanese_title=row.japanese_title,
                                     period=row.airing_period or str(row.year or ''), review=row.review) for row in rows.iterator(chunk_size=1000))
        return Response({'count': count, 'scope': '全部未拒绝投稿'}, headers={'Cache-Control': 'private, no-store'})

    @action(detail=False, methods=("get",), url_path="available-tags")
    def available_tags(self, request):
        tags = set()
        submissions = FeaturedSubmission.objects.exclude(
            audit_status=FeaturedSubmission.AuditStatus.REJECTED,
        ).values_list("tags", flat=True)
        for submission_tags in submissions.iterator():
            tags.update(submission_tags or [])
        return Response({"tags": sorted(tags)})


class AdminSessionView(APIView):
    """Verify that the current JWT belongs to a superuser."""

    permission_classes = (IsSuperUser,)

    def get(self, request):
        return Response(
            {
                "id": request.user.pk,
                "username": request.user.username,
                "email": request.user.email,
                "is_superuser": True,
            }
        )


class AdminPublicJournalProfileViewSet(viewsets.ReadOnlyModelViewSet):
    """Review, approve, reject, or revoke public-journal passes."""

    serializer_class = AdminPublicJournalProfileSerializer
    permission_classes = (IsSuperUser,)
    http_method_names = ("get", "post", "head", "options")
    filter_backends = (filters.SearchFilter,)
    search_fields = ("=user__username", "nickname", "user__email")

    def get_queryset(self):
        queryset = UserProfile.objects.filter(
            public_status__in=(
                UserProfile.PublicStatus.PENDING,
                UserProfile.PublicStatus.APPROVED,
            )
        ).select_related("user")
        requested_status = self.request.query_params.get("status", "").strip()
        if requested_status in {
            UserProfile.PublicStatus.PENDING,
            UserProfile.PublicStatus.APPROVED,
        }:
            queryset = queryset.filter(public_status=requested_status)
        return queryset.order_by("public_status", "user__username")

    def _get_locked_profile(self, pk):
        return generics.get_object_or_404(
            UserProfile.objects.select_for_update().select_related("user"),
            pk=pk,
        )

    def _response(self, profile, detail):
        return Response(
            {
                "detail": detail,
                "profile": self.get_serializer(profile).data,
            }
        )

    @action(detail=True, methods=("post",))
    @transaction.atomic
    def approve(self, request, pk=None):
        profile = self._get_locked_profile(pk)
        if profile.public_status != UserProfile.PublicStatus.PENDING:
            return Response(
                {"detail": "只有审核中的申请可以发放通行证。"},
                status=status.HTTP_409_CONFLICT,
            )
        profile.public_status = UserProfile.PublicStatus.APPROVED
        profile.save(update_fields=("public_status", "is_public"))
        UserNotification.objects.create(
            user=profile.user,
            message="恭喜，你的个人手账已通过审核并进入番剧共创大厅。",
        )
        return self._response(profile, "通行证已发放，手账现已公开。")

    @action(detail=True, methods=("post",))
    @transaction.atomic
    def reject(self, request, pk=None):
        profile = self._get_locked_profile(pk)
        if profile.public_status != UserProfile.PublicStatus.PENDING:
            return Response(
                {"detail": "只有审核中的申请可以打回。"},
                status=status.HTTP_409_CONFLICT,
            )
        reason_serializer = AdminRejectReasonSerializer(data=request.data)
        reason_serializer.is_valid(raise_exception=True)
        reject_reason = reason_serializer.validated_data["reject_reason"]
        profile.public_status = UserProfile.PublicStatus.PRIVATE
        profile.save(update_fields=("public_status", "is_public"))
        UserNotification.objects.create(
            user=profile.user,
            message=(
                "抱歉，您的手账分享未能通过审核。"
                f"原因：{reject_reason}"
            ),
        )
        return self._response(profile, "申请已打回，手账保持私密。")

    @action(detail=True, methods=("post",))
    @transaction.atomic
    def revoke(self, request, pk=None):
        profile = self._get_locked_profile(pk)
        if (
            profile.public_status != UserProfile.PublicStatus.APPROVED
            or not profile.is_public
        ):
            return Response(
                {"detail": "该用户当前没有可吊销的公开通行证。"},
                status=status.HTTP_409_CONFLICT,
            )
        profile.public_status = UserProfile.PublicStatus.PRIVATE
        profile.save(update_fields=("public_status", "is_public"))
        UserNotification.objects.create(
            user=profile.user,
            message="你的番剧共创通行证已被管理员吊销，手账现已恢复私密。",
        )
        return self._response(profile, "通行证已吊销，该手账已立即停止公开。")


def _get_admin_review_profile(username):
    return generics.get_object_or_404(
        UserProfile.objects.select_related("user"),
        user__username=username,
        public_status__in=(
            UserProfile.PublicStatus.PENDING,
            UserProfile.PublicStatus.APPROVED,
        ),
    )


class AdminPublicJournalDetailView(generics.ListAPIView):
    """Superuser-only live record view for pending and approved journals."""

    serializer_class = UserAnimeRecordSerializer

    def get_serializer_context(self):
        return {**super().get_serializer_context(), 'public_sources': True}
    permission_classes = (IsSuperUser,)
    pagination_class = UserAnimeRecordPagination

    def get_queryset(self):
        profile = _get_admin_review_profile(self.kwargs["username"])
        queryset = (
            UserAnimeRecord.objects.filter(user=profile.user)
            .select_related("user", "anime", "recommendation_identity__catalog_anime", "identity_override__target")
            .prefetch_related("tag_preferences")
        )
        queryset = _apply_record_filters(
            queryset,
            self.request,
            filter_owner=profile.user,
        )
        return _order_record_queryset(
            queryset,
            self.request.query_params.get("sort", "date-desc"),
        )


class AdminPublicJournalStatsView(APIView):
    permission_classes = (IsSuperUser,)

    def get(self, request, username):
        profile = _get_admin_review_profile(username)
        queryset = UserAnimeRecord.objects.filter(user=profile.user).select_related(
            "anime",
        )
        return Response(_build_record_stats(queryset, owner=profile.user))


class AdminPublicJournalFilterOptionsView(APIView):
    permission_classes = (IsSuperUser,)

    def get(self, request, username):
        profile = _get_admin_review_profile(username)
        queryset = UserAnimeRecord.objects.filter(user=profile.user).select_related(
            "anime",
        )
        return Response(_build_shared_journal_filter_options(queryset, profile.user))


class AdminFeaturedSubmissionViewSet(viewsets.ReadOnlyModelViewSet):
    """Superuser-only queue and audit actions for featured submissions."""

    serializer_class = AdminFeaturedSubmissionSerializer
    permission_classes = (IsSuperUser,)
    http_method_names = ("get", "post", "head", "options")

    def get_queryset(self):
        return FeaturedSubmission.objects.filter(
            audit_status__in=(
                FeaturedSubmission.AuditStatus.PENDING,
                FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED,
            )
        ).select_related("user", "user__profile", "source_anime")

    def _get_locked_submission(self, pk):
        # Do not reuse the queue queryset here. It joins nullable relations such as
        # source_anime and user.profile; PostgreSQL rejects SELECT ... FOR UPDATE
        # across the nullable side of those outer joins.
        return generics.get_object_or_404(
            FeaturedSubmission.objects.select_for_update().filter(
                audit_status__in=(
                    FeaturedSubmission.AuditStatus.PENDING,
                    FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED,
                )
            ),
            pk=pk,
        )

    @staticmethod
    def _transition_response(submission_id, audit_status, detail):
        """Keep mutation responses independent from media-storage serialization."""

        return Response(
            {
                "detail": detail,
                "submission_id": submission_id,
                "audit_status": audit_status,
            }
        )

    @action(detail=True, methods=("post",), url_path="approve")
    @transaction.atomic
    def approve(self, request, pk=None):
        submission = self._get_locked_submission(pk)

        if submission.audit_status == FeaturedSubmission.AuditStatus.PENDING:
            submission.audit_status = FeaturedSubmission.AuditStatus.APPROVED
            submission.save(update_fields=("audit_status", "updated_at"))
            return self._transition_response(
                submission.pk,
                submission.audit_status,
                "已通过该精选专栏投稿。",
            )

        if submission.audit_status != FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED:
            return Response(
                {"detail": "该投稿当前状态不允许执行此操作。"},
                status=status.HTTP_409_CONFLICT,
            )

        submission_id = submission.pk
        title = submission.chinese_title
        user = submission.user
        UserNotification.objects.create(
            user=user,
            message=f"{title}的精选专栏已按你的申请撤下。",
        )
        submission.delete()
        return self._transition_response(
            submission_id,
            "removed",
            "已批准撤下该精选专栏。",
        )

    @action(detail=True, methods=("post",), url_path="reject")
    @transaction.atomic
    def reject(self, request, pk=None):
        submission = self._get_locked_submission(pk)
        reason_serializer = AdminRejectReasonSerializer(data=request.data)
        reason_serializer.is_valid(raise_exception=True)
        reject_reason = reason_serializer.validated_data["reject_reason"]

        if submission.audit_status == FeaturedSubmission.AuditStatus.PENDING:
            submission.audit_status = FeaturedSubmission.AuditStatus.REJECTED
            submission.save(update_fields=("audit_status", "updated_at"))
            UserNotification.objects.create(
                user=submission.user,
                message=(
                    f"抱歉，您的番剧点评《{submission.chinese_title}》"
                    f"未能入选精选专栏。原因：{reject_reason}"
                ),
            )
            return self._transition_response(
                submission.pk,
                submission.audit_status,
                "已打回该精选专栏投稿。",
            )

        if submission.audit_status != FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED:
            return Response(
                {"detail": "该投稿当前状态不允许执行此操作。"},
                status=status.HTTP_409_CONFLICT,
            )

        FeaturedSubmission.objects.filter(pk=submission.pk).update(
            audit_status=FeaturedSubmission.AuditStatus.APPROVED,
            updated_at=timezone.now(),
        )
        UserNotification.objects.create(
            user=submission.user,
            message=(
                f"《{submission.chinese_title}》的撤下申请未获批准，"
                f"专栏将继续展示。原因：{reject_reason}"
            ),
        )
        return self._transition_response(
            submission.pk,
            FeaturedSubmission.AuditStatus.APPROVED,
            "已驳回撤下申请，该专栏将继续展示。",
        )
