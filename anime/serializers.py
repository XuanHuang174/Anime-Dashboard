import json
import logging
import re
import unicodedata
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.files.storage import default_storage
from django.db.models import Count
from django.db import transaction
from rest_framework import serializers
from rest_framework.validators import UniqueTogetherValidator
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer
from PIL import Image, UnidentifiedImageError

from .models import (
    Anime,
    FeaturedQuickFilter,
    FeaturedSubmission,
    TAG_COLOR_KEYS,
    UserAnimeRecord,
    UserNotification,
    UserProfile,
    UserQuickFilter,
)
from .tag_services import get_record_tag_colors, initialize_record_tag_colors
from .showcase_services import publish_new_showcase_record
from .utils.scraper import MetadataScraper


logger = logging.getLogger(__name__)


STRICT_EMAIL_PATTERN = re.compile(
    r"^[A-Z0-9!#$%&'*+/=?^_`{|}~-]+"
    r"(?:\.[A-Z0-9!#$%&'*+/=?^_`{|}~-]+)*"
    r"@(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+"
    r"[A-Z]{2,6}$",
    re.IGNORECASE | re.ASCII,
)

KNOWN_PROVIDER_DOMAINS = {
    "qq": {"qq.com", "vip.qq.com"},
    "163": {"163.com", "vip.163.com"},
    "126": {"126.com"},
    "yeah": {"yeah.net"},
    "gmail": {"gmail.com"},
    "outlook": {"outlook.com"},
    "hotmail": {"hotmail.com"},
    "live": {"live.com"},
}

MAX_IMAGE_UPLOAD_SIZE = 5 * 1024 * 1024


def normalize_anime_identity(value, *, strip_book_title_marks=False):
    """Normalize harmless typography differences before matching an anime."""

    normalized = unicodedata.normalize("NFKC", str(value or ""))
    normalized = re.sub(r"\s+", "", normalized).strip().casefold()
    if strip_book_title_marks:
        normalized = normalized.removeprefix("《").removesuffix("》")
    return normalized


ALLOWED_IMAGE_FORMATS = {"JPEG", "PNG", "WEBP", "GIF"}


def validate_uploaded_image(image, *, label):
    """Validate the actual image stream instead of trusting its file suffix."""

    if image is None:
        return None

    if image.size > MAX_IMAGE_UPLOAD_SIZE:
        raise serializers.ValidationError(f"{label}图片不能超过 5MB。")

    original_position = image.tell()
    try:
        uploaded_image = Image.open(image)
        image_format = (uploaded_image.format or "").upper()
        uploaded_image.verify()
    except (OSError, UnidentifiedImageError, ValueError) as error:
        raise serializers.ValidationError(
            f"{label}必须是有效的图片文件。",
        ) from error
    finally:
        image.seek(original_position)

    if image_format not in ALLOWED_IMAGE_FORMATS:
        raise serializers.ValidationError(
            f"{label}仅支持 JPG、PNG、WebP 或 GIF 格式。",
        )
    return image


def validate_strict_email(value):
    """Normalize an address and reject malformed or mistyped provider domains."""

    email = get_user_model().objects.normalize_email(value).strip().lower()
    if not STRICT_EMAIL_PATTERN.fullmatch(email):
        raise serializers.ValidationError("请输入正确格式的邮箱地址。")

    domain = email.rsplit("@", 1)[1]
    labels = domain.split(".")
    provider_name = labels[-2] if len(labels) >= 2 else ""
    allowed_domains = KNOWN_PROVIDER_DOMAINS.get(provider_name)
    if allowed_domains is not None and domain not in allowed_domains:
        raise serializers.ValidationError("请输入正确格式的邮箱地址。")

    return email


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):
    """Return a Chinese authentication error without changing JWT behavior."""

    default_error_messages = {
        **TokenObtainPairSerializer.default_error_messages,
        "no_active_account": "邮箱或密码不正确，请检查后重试。",
    }


class UserRegistrationSerializer(serializers.Serializer):
    """Register an inactive account whose login name is its email address."""

    email = serializers.EmailField(
        max_length=150,
        error_messages={"invalid": "请输入正确格式的邮箱地址。"},
    )
    password = serializers.CharField(
        write_only=True,
        trim_whitespace=False,
        style={"input_type": "password"},
    )
    password_confirm = serializers.CharField(
        write_only=True,
        trim_whitespace=False,
        required=False,
        style={"input_type": "password"},
    )

    def validate_email(self, value):
        user_model = get_user_model()
        email = validate_strict_email(value)
        if user_model.objects.filter(email__iexact=email).exists():
            raise serializers.ValidationError("该邮箱已被注册。")
        if user_model.objects.filter(username__iexact=email).exists():
            raise serializers.ValidationError("该邮箱已被注册。")
        return email

    def validate(self, attrs):
        password_confirm = attrs.pop("password_confirm", None)
        if password_confirm is not None and attrs["password"] != password_confirm:
            raise serializers.ValidationError(
                {"password_confirm": "两次输入的密码不一致。"}
            )

        user_model = get_user_model()
        candidate = user_model(username=attrs["email"], email=attrs["email"])
        try:
            validate_password(attrs["password"], user=candidate)
        except DjangoValidationError as error:
            raise serializers.ValidationError(
                {"password": list(error.messages)}
            ) from error
        return attrs

    def create(self, validated_data):
        user_model = get_user_model()
        email = validated_data["email"]
        return user_model.objects.create_user(
            username=email,
            email=email,
            password=validated_data["password"],
            is_active=False,
        )


class PasswordResetRequestSerializer(serializers.Serializer):
    """Validate the email submitted to the password-reset endpoint."""

    email = serializers.EmailField(
        max_length=254,
        error_messages={"invalid": "请输入正确格式的邮箱地址。"},
    )

    def validate_email(self, value):
        return validate_strict_email(value)


class PasswordResetConfirmSerializer(serializers.Serializer):
    """Validate a reset token payload and the replacement password."""

    uid = serializers.CharField()
    token = serializers.CharField()
    new_password = serializers.CharField(
        write_only=True,
        trim_whitespace=False,
        style={"input_type": "password"},
    )

    def validate_new_password(self, value):
        user = self.context.get("user")
        try:
            validate_password(value, user=user)
        except DjangoValidationError as error:
            raise serializers.ValidationError(list(error.messages)) from error
        return value


class UserProfileSerializer(serializers.ModelSerializer):
    can_manage_homepage = serializers.SerializerMethodField()

    def get_can_manage_homepage(self, profile):
        from .home_editorial import can_manage_homepage
        return can_manage_homepage(profile.user)

    username = serializers.CharField(source="user.username", read_only=True)
    email = serializers.EmailField(source="user.email", read_only=True)
    avatar = serializers.ImageField(required=False, allow_null=True)

    @transaction.atomic
    def update(self, instance, validated_data):
        # Profile edits must not write an old rating snapshot back over a settings save.
        current = UserProfile.objects.select_for_update().get(pk=instance.pk)
        for key, value in validated_data.items():
            setattr(current, key, value)
        if validated_data:
            current.save(update_fields=list(validated_data))
        return current

    class Meta:
        model = UserProfile
        fields = (
            "username",
            "email",
            "nickname",
            "showcase_subtitle",
            "rating_preferences",
            "avatar",
            "rating_revision",
            "max_featured_limit",
            "public_status",
            "is_public",
            "is_push_enabled",
            "can_manage_homepage",
        )
        read_only_fields = (
            "rating_preferences",
            "username",
            "email",
            "rating_revision",
            "max_featured_limit",
            "public_status",
            "is_public",
            "can_manage_homepage",
        )

    def validate_avatar(self, avatar):
        return validate_uploaded_image(avatar, label="头像")

    def validate_nickname(self, value):
        nickname = value.strip()
        if not nickname:
            return ""

        profiles = UserProfile.objects.filter(nickname__iexact=nickname)
        if self.instance is not None:
            profiles = profiles.exclude(pk=self.instance.pk)
        if profiles.exists():
            raise serializers.ValidationError("该昵称已被使用，请更换一个。")
        return nickname


class PublicUserProfileSerializer(serializers.ModelSerializer):
    """Public-safe showcase identity; deliberately excludes the email address."""

    username = serializers.CharField(source="user.username", read_only=True)
    avatar = serializers.ImageField(read_only=True)

    class Meta:
        model = UserProfile
        fields = ("username", "nickname", "showcase_subtitle", "avatar", "rating_preferences")
        read_only_fields = fields


class PublicJournalStatusSerializer(serializers.ModelSerializer):
    """Current user's public-journal pass status."""

    class Meta:
        model = UserProfile
        fields = ("public_status", "is_public")
        read_only_fields = fields


class PublicJournalLobbySerializer(serializers.ModelSerializer):
    """Small public-hall card without exposing a user's complete journal."""

    username = serializers.CharField(source="user.username", read_only=True)
    avatar = serializers.ImageField(read_only=True)
    completed_count = serializers.IntegerField(read_only=True)
    average_score = serializers.DecimalField(
        max_digits=4,
        decimal_places=2,
        read_only=True,
        allow_null=True,
    )
    movie_count = serializers.IntegerField(read_only=True)
    ova_count = serializers.IntegerField(read_only=True)
    short_count = serializers.IntegerField(read_only=True)
    masterpiece_count = serializers.IntegerField(read_only=True)
    top_anime_poster_urls = serializers.SerializerMethodField()

    class Meta:
        model = UserProfile
        fields = (
            "username",
            "nickname",
            "showcase_subtitle",
            "rating_preferences",
            "avatar",
            "completed_count",
            "average_score",
            "movie_count",
            "ova_count",
            "short_count",
            "masterpiece_count",
            "top_anime_poster_urls",
        )
        read_only_fields = fields

    def get_top_anime_poster_urls(self, profile):
        request = self.context.get("request")
        posters = []
        for rank in range(1, 4):
            image_name = getattr(profile, f"top_poster_image_{rank}", "") or ""
            remote_url = getattr(profile, f"top_poster_url_{rank}", "") or ""
            if image_name:
                media_url = default_storage.url(image_name)
                posters.append(
                    request.build_absolute_uri(media_url) if request else media_url
                )
            elif remote_url:
                posters.append(remote_url)
        return posters


class AdminPublicJournalProfileSerializer(serializers.ModelSerializer):
    """Administrator-only identity and pass state for public-journal reviews."""

    username = serializers.CharField(source="user.username", read_only=True)
    email = serializers.EmailField(source="user.email", read_only=True)
    avatar = serializers.ImageField(read_only=True)

    class Meta:
        model = UserProfile
        fields = (
            "id",
            "username",
            "email",
            "nickname",
            "showcase_subtitle",
            "avatar",
            "public_status",
            "is_public",
        )
        read_only_fields = fields


class AdminRejectReasonSerializer(serializers.Serializer):
    """Validate the administrator's reason before a rejection is committed."""

    reject_reason = serializers.CharField(
        max_length=500,
        trim_whitespace=True,
        allow_blank=False,
        error_messages={
            "blank": "请填写退回原因。",
            "required": "请填写退回原因。",
            "max_length": "退回原因不能超过 500 个字符。",
        },
    )


class ChangePasswordSerializer(serializers.Serializer):
    """Validate the authenticated user's current and replacement passwords."""

    old_password = serializers.CharField(
        write_only=True,
        trim_whitespace=False,
        style={"input_type": "password"},
    )
    new_password = serializers.CharField(
        write_only=True,
        trim_whitespace=False,
        style={"input_type": "password"},
    )

    def validate_old_password(self, value):
        user = self.context["request"].user
        if not user.check_password(value):
            raise serializers.ValidationError("当前密码不正确。")
        return value

    def validate_new_password(self, value):
        user = self.context["request"].user
        try:
            validate_password(value, user=user)
        except DjangoValidationError as error:
            raise serializers.ValidationError(list(error.messages)) from error
        return value

    def validate(self, attrs):
        if attrs["old_password"] == attrs["new_password"]:
            raise serializers.ValidationError(
                {"new_password": "新密码不能与当前密码相同。"},
            )
        return attrs


class AccountDeletionSerializer(serializers.Serializer):
    password = serializers.CharField(
        write_only=True,
        trim_whitespace=False,
        style={"input_type": "password"},
    )
    confirmation = serializers.CharField(write_only=True)

    def validate_password(self, password):
        request = self.context["request"]
        if not request.user.check_password(password):
            raise serializers.ValidationError("当前密码不正确。")
        return password

    def validate_confirmation(self, confirmation):
        if confirmation != "DELETE":
            raise serializers.ValidationError("缺少有效的永久注销确认。")
        return confirmation


class JsonStringListField(serializers.JSONField):
    """Accept a list or a JSON-encoded list from multipart forms."""

    def to_internal_value(self, data):
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except json.JSONDecodeError as error:
                raise serializers.ValidationError("必须是合法的 JSON 数组。") from error

        value = super().to_internal_value(data)
        if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
            raise serializers.ValidationError("必须是字符串数组。")
        return value


class JsonStringMapField(serializers.JSONField):
    """Accept a string-to-string mapping or its JSON-encoded representation."""

    def to_internal_value(self, data):
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except json.JSONDecodeError as error:
                raise serializers.ValidationError("必须是合法的 JSON 对象。") from error

        value = super().to_internal_value(data)
        if not isinstance(value, dict) or any(
            not isinstance(key, str) or not isinstance(item, str)
            for key, item in value.items()
        ):
            raise serializers.ValidationError("必须是字符串到字符串的映射。")
        if any(not key.strip() or item not in TAG_COLOR_KEYS for key, item in value.items()):
            raise serializers.ValidationError("包含无效的标签名或颜色方案。")
        return value


class AnimeBasicSerializer(serializers.ModelSerializer):
    """Compact anime representation embedded in private user records."""

    class Meta:
        model = Anime
        fields = (
            "id",
            "bgm_id",
            "chinese_title",
            "japanese_title",
            "airing_period",
            "studio",
            "episodes",
            "description",
            "poster_url",
            "poster_image",
            "baike_url",
            "base_tags",
            "tag_colors",
        )
        read_only_fields = fields


class AnimeSerializer(serializers.ModelSerializer):
    """Public anime library representation; writes require authentication."""

    base_tags = JsonStringListField(required=False)
    tag_colors = JsonStringMapField(required=False)
    is_added = serializers.SerializerMethodField()

    class Meta:
        model = Anime
        fields = (
            "id",
            "bgm_id",
            "chinese_title",
            "japanese_title",
            "airing_period",
            "studio",
            "episodes",
            "description",
            "poster_url",
            "poster_image",
            "baike_url",
            "base_tags",
            "tag_colors",
            "is_added",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("id", "bgm_id", "is_added", "created_at", "updated_at")
        validators = (
            UniqueTogetherValidator(
                queryset=Anime.objects.all(),
                fields=("chinese_title", "japanese_title", "airing_period"),
                message="同一放送季度下已存在相同名称的番剧，请核对中文名、日文名或放送季度。",
            ),
        )

    def get_is_added(self, anime):
        annotated_value = getattr(anime, "is_added", None)
        if annotated_value is not None:
            return bool(annotated_value)

        request = self.context.get("request")
        if not request or not request.user.is_authenticated:
            return False
        return UserAnimeRecord.objects.filter(
            user=request.user,
            anime=anime,
        ).exists()

    def validate_poster_image(self, poster_image):
        return validate_uploaded_image(poster_image, label="海报")

    def update(self, instance, validated_data):
        if "tag_colors" in validated_data:
            raise serializers.ValidationError(
                {
                    "tag_colors": (
                        "标签配色属于用户私人手账，请通过追番记录详情接口修改。"
                    )
                }
            )
        return super().update(instance, validated_data)


class PrivateAnimeMetadataSerializer(AnimeSerializer):
    """Validate a user's isolated anime snapshot without public-library uniqueness."""

    bangumi_url = serializers.CharField(required=False, allow_blank=True, max_length=1000)

    def validate_bangumi_url(self, value):
        from .journal_sources import normalize_bangumi_url
        return normalize_bangumi_url(value)

    class Meta(AnimeSerializer.Meta):
        fields = AnimeSerializer.Meta.fields + ('bangumi_url',)
        validators = ()


class JournalAnimeImportSerializer(serializers.Serializer):
    """Portable anime metadata accepted by the journal import endpoint."""

    def to_internal_value(self, data):
        if isinstance(data, dict):
            # Older API-shaped exports contain both the displayed persisted image
            # and an upstream fallback. Canonical backups only use poster_url.
            data = dict(data)
            image = data.get('poster_image')
            if image not in (None, ''):
                data['poster_url'] = image
            elif not data.get('poster_url') and data.get('cover') not in (None, ''):
                data['poster_url'] = data['cover']
        return super().to_internal_value(data)

    def validate_poster_url(self, value):
        from urllib.parse import urlsplit
        if value:
            parsed = urlsplit(value)
            if parsed.scheme not in ('http', 'https') or parsed.username or parsed.password:
                raise serializers.ValidationError('海报必须是可恢复的 HTTP/HTTPS 地址，不能使用临时或本地文件地址。')
        return value

    chinese_title = serializers.CharField(max_length=200)
    bangumi_url = serializers.CharField(required=False, allow_blank=True, default='', max_length=1000)

    def validate_bangumi_url(self, value):
        from .journal_sources import normalize_bangumi_url
        return normalize_bangumi_url(value)
    identity_reference = serializers.DictField(required=False, allow_null=True, default=None)
    identity_correction = serializers.DictField(required=False, allow_null=True)

    def validate_identity_correction(self, value):
        if value is not None and (set(value) != {'bangumi_id', 'proof'}
                or value['bangumi_id'] is not None and (type(value['bangumi_id']) is not int or not 1 <= value['bangumi_id'] <= 2147483647)
                or not isinstance(value['proof'], str) or not 1 <= len(value['proof']) <= 4096):
            raise serializers.ValidationError('私人关联更正格式不合法。')
        return value

    def validate_identity_reference(self, value):
        if value is None:
            return None
        if (set(value) != {'bangumi_id', 'proof'} or type(value['bangumi_id']) is not int
            or not 1 <= value['bangumi_id'] <= 2_147_483_647 or not isinstance(value['proof'], str)
            or not 1 <= len(value['proof']) <= 2048):
            raise serializers.ValidationError('作品身份引用格式不合法。')
        return value
    japanese_title = serializers.CharField(
        max_length=200,
        required=False,
        allow_blank=True,
        default="",
    )
    airing_period = serializers.CharField(max_length=32)
    studio = serializers.CharField(
        max_length=200,
        required=False,
        allow_blank=True,
        default="",
    )
    episodes = serializers.CharField(
        max_length=50,
        required=False,
        allow_blank=True,
        default="",
    )
    description = serializers.CharField(
        required=False,
        allow_blank=True,
        default="",
    )
    poster_url = serializers.URLField(
        max_length=1000,
        required=False,
        allow_blank=True,
        default="",
    )
    baike_url = serializers.URLField(
        max_length=1000,
        required=False,
        allow_blank=True,
        default="",
    )
    base_tags = serializers.ListField(
        child=serializers.CharField(max_length=50, allow_blank=False),
        required=False,
        default=list,
        max_length=100,
    )
    tag_colors = serializers.DictField(
        child=serializers.ChoiceField(choices=sorted(TAG_COLOR_KEYS)),
        required=False,
        default=dict,
    )

    def validate_base_tags(self, tags):
        return list(dict.fromkeys(tag.strip() for tag in tags if tag.strip()))

    def validate_tag_colors(self, tag_colors):
        normalized = {}
        for tag, color in tag_colors.items():
            normalized_tag = tag.strip()
            if not normalized_tag:
                raise serializers.ValidationError("标签名称不能为空。")
            normalized[normalized_tag] = color
        return normalized


class JournalRecordImportSerializer(serializers.Serializer):
    """Validate one portable record without accepting user or database IDs."""

    anime = JournalAnimeImportSerializer()
    record_ref = serializers.RegexField(r'^[A-Za-z0-9_-]{1,64}$', required=False)
    watch_history = serializers.DictField(required=False)
    watch_plan = serializers.DictField(required=False, allow_null=True)

    def validate(self, attrs):
        if 'watch_history' in attrs:
            from .watch_history import validate_backup
            attrs['watch_history'] = validate_backup(attrs['watch_history'], {
                'watch_status': attrs['watch_status'], 'watched_eps': attrs['watched_eps'], 'total_eps': attrs['total_eps']})
        if 'watch_plan' in attrs:
            from .watch_plans import validate_plan_backup
            attrs['watch_plan'] = validate_plan_backup(attrs['watch_plan'], attrs.get('watch_history'), attrs['watch_status'])
        return attrs
    personal_score = serializers.DecimalField(
        max_digits=3,
        decimal_places=1,
        min_value=Decimal("0.0"),
        max_value=Decimal("10.0"),
        required=False,
        allow_null=True,
        default=None,
    )
    watch_status = serializers.ChoiceField(
        choices=UserAnimeRecord.WatchStatus.choices,
        default=UserAnimeRecord.WatchStatus.PLAN_TO_WATCH,
    )
    watched_eps = serializers.IntegerField(min_value=0, required=False, default=0)
    total_eps = serializers.IntegerField(min_value=0, required=False, default=0)
    review = serializers.CharField(required=False, allow_blank=True, default="")
    custom_tags = serializers.ListField(
        child=serializers.CharField(max_length=50, allow_blank=False),
        required=False,
        default=list,
        max_length=100,
    )

    def validate_custom_tags(self, tags):
        return list(dict.fromkeys(tag.strip() for tag in tags if tag.strip()))


class UserAnimeRecordSerializer(serializers.ModelSerializer):
    user = serializers.CharField(source="user.username", read_only=True)
    anime = serializers.SerializerMethodField()
    anime_id = serializers.PrimaryKeyRelatedField(
        source="anime",
        queryset=Anime.objects.filter(is_active=True),
        write_only=True,
    )
    watch_status_display = serializers.CharField(
        source="get_watch_status_display",
        read_only=True,
    )

    class Meta:
        model = UserAnimeRecord
        fields = (
            "id",
            "user",
            "anime",
            "anime_id",
            "personal_score",
            "watch_status",
            "watch_status_display",
            "watched_eps",
            "total_eps",
            "watch_revision",
            "review",
            "custom_tags",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("id", "user", "anime", "created_at", "updated_at", "watch_revision")

    def validate(self, attrs):
        watched_eps = attrs.get(
            "watched_eps",
            self.instance.watched_eps if self.instance is not None else 0,
        )
        total_eps = attrs.get(
            "total_eps",
            self.instance.total_eps if self.instance is not None else 0,
        )
        if total_eps > 0 and watched_eps > total_eps:
            raise serializers.ValidationError(
                {"watched_eps": "已观看集数不能超过总集数。"},
            )
        request = self.context.get("request")
        if request is None or not request.user.is_authenticated:
            return attrs

        anime = attrs.get("anime")
        if anime is None and self.instance is not None:
            anime = self.instance.anime

        records = UserAnimeRecord.objects.filter(user=request.user, anime=anime)
        if self.instance is not None:
            records = records.exclude(pk=self.instance.pk)

        if anime is not None and records.exists():
            raise serializers.ValidationError(
                {"anime_id": "你已经为这部番剧创建过追番记录。"}
            )

        return attrs

    def get_anime(self, record):
        data = AnimeBasicSerializer(
            record.anime,
            context=self.context,
        ).data
        metadata = record.effective_anime_metadata()
        request = self.context.get("request")
        private_image = metadata.pop("poster_image")
        data.update(metadata)
        from .journal_sources import confirmed_source_id, bangumi_url
        private_source = bool(request and request.user.pk == record.user_id and not self.context.get('public_sources'))
        identity = confirmed_source_id(record, private=private_source)
        data['confirmed_bangumi_id'] = identity
        data['bangumi_url'] = metadata['bangumi_url'] or bangumi_url(identity)
        if private_source and getattr(getattr(record, 'identity_override', None), 'enabled', False):
            data['bangumi_url'] = bangumi_url(identity)
        if private_image:
            data["poster_image"] = (
                request.build_absolute_uri(private_image.url)
                if request
                else private_image.url
            )
        else:
            data["poster_image"] = None
        # Keep the existing frontend contract while replacing the shared map
        # with colors owned exclusively by this user's private record.
        data["tag_colors"] = get_record_tag_colors(record)
        return data

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        if request is None or request.user.pk != instance.user_id:
            data.pop('watch_revision', None)
        if self.context.get('private_plans') and request is not None and request.user.pk == instance.user_id:
            plan = getattr(instance, 'watch_plan', None)
            data['watch_plan_summary'] = {'state': plan.state, 'priority': plan.priority} if plan else None
        publication = getattr(instance, "_showcase_publication", None)
        if publication is not None and request is not None and request.user.pk == instance.user_id:
            data["showcase_publication"] = publication
        return data


class UserQuickFilterSerializer(serializers.ModelSerializer):
    watch_statuses = serializers.ListField(child=serializers.ChoiceField(choices=UserAnimeRecord.WatchStatus.choices), required=False, max_length=4)
    exclude_tags = serializers.ListField(child=serializers.CharField(max_length=50), required=False, max_length=8)
    exclude_title_keywords = serializers.ListField(child=serializers.CharField(max_length=30), required=False, max_length=4)
    tags = serializers.ListField(
        child=serializers.CharField(max_length=50, allow_blank=False),
        allow_empty=True,
        required=False,
        max_length=8,
    )
    title_keywords = serializers.ListField(
        child=serializers.CharField(max_length=30, allow_blank=False),
        required=False,
        max_length=4,
    )

    class Meta:
        model = UserQuickFilter
        fields = (
            "id", "name", "tags", "title_keywords", "match_mode", "exclude_tags", "exclude_title_keywords", "year_from", "year_to",
            "score_min", "score_max", "score_state", "watch_statuses", "review_state", "plan_state", "plan_priority", "sort_order", "created_at", "updated_at",
        )
        read_only_fields = ("id", "sort_order", "created_at", "updated_at")

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get('request')
        if not self.context.get('private_plans') or request is None or request.user.pk != getattr(instance, 'user_id', None):
            data.pop('plan_state', None); data.pop('plan_priority', None)
        return data

    def validate_tags(self, tags):
        normalized = list(dict.fromkeys(tag.strip() for tag in tags if tag.strip()))
        return normalized

    def validate(self, attrs):
        attrs = super().validate(attrs)
        for key in ('tags', 'title_keywords', 'exclude_tags', 'exclude_title_keywords'):
            if key in attrs:
                attrs[key] = list(dict.fromkeys(attrs[key]))
        values = {key: attrs.get(key, getattr(self.instance, key, [])) for key in
                  ('tags', 'title_keywords', 'exclude_tags', 'exclude_title_keywords')}
        year_from = attrs.get('year_from', getattr(self.instance, 'year_from', None))
        year_to = attrs.get('year_to', getattr(self.instance, 'year_to', None))
        if year_from is not None and year_to is not None and year_from > year_to:
            raise serializers.ValidationError('年份起点不能大于终点。')
        score_min = attrs.get('score_min', getattr(self.instance, 'score_min', None))
        score_max = attrs.get('score_max', getattr(self.instance, 'score_max', None))
        score_state = attrs.get('score_state', getattr(self.instance, 'score_state', 'any'))
        if score_min is not None and score_max is not None and score_min > score_max:
            raise serializers.ValidationError('评分下限不能高于上限。')
        has_score_range = score_min is not None or score_max is not None
        if has_score_range and score_state == 'unrated':
            raise serializers.ValidationError('仅未评分不能同时设置评分区间，请清空区间。')
        if has_score_range:
            attrs['score_state'] = score_state = 'rated'
        statuses = attrs.get('watch_statuses', getattr(self.instance, 'watch_statuses', []))
        if len(set(statuses)) != len(statuses):
            raise serializers.ValidationError('观看状态不能重复。')
        plan_state = attrs.get('plan_state', getattr(self.instance, 'plan_state', 'any'))
        plan_priority = attrs.get('plan_priority', getattr(self.instance, 'plan_priority', None))
        if plan_state == 'none' and plan_priority is not None:
            raise serializers.ValidationError('无安排不能同时限定计划优先级。')
        review_state = attrs.get('review_state', getattr(self.instance, 'review_state', 'any'))
        if not any(values.values()) and year_from is None and year_to is None and not has_score_range and score_state == 'any' and not statuses and review_state == 'any' and plan_state == 'any' and plan_priority is None:
            raise serializers.ValidationError("请至少设置一项筛选条件。")
        if set(values['tags']) & set(values['exclude_tags']):
            raise serializers.ValidationError("标签不能同时包含与排除。")
        if {v.casefold() for v in values['title_keywords']} & {v.casefold() for v in values['exclude_title_keywords']}:
            raise serializers.ValidationError("标题词不能同时包含与排除。")
        return attrs

    def validate_name(self, value):
        """Reject duplicate names before the database unique constraint fires."""

        name = value.strip()
        if not name:
            raise serializers.ValidationError("筛选名称不能为空。")

        if self.context.get('preview'):
            return name

        model = self.Meta.model
        duplicates = model.objects.filter(name__iexact=name)
        if model is UserQuickFilter:
            request = self.context.get("request")
            if request is not None and request.user.is_authenticated:
                duplicates = duplicates.filter(user=request.user)
            else:
                duplicates = duplicates.none()
        if self.instance is not None:
            duplicates = duplicates.exclude(pk=self.instance.pk)
        if duplicates.exists():
            raise serializers.ValidationError(
                "该筛选名称已存在，请更换名称或编辑已有组合。",
            )
        return name


class FeaturedQuickFilterSerializer(UserQuickFilterSerializer):
    """Global quick-filter configuration shared by the featured page."""

    class Meta(UserQuickFilterSerializer.Meta):
        model = FeaturedQuickFilter
        fields = tuple(field for field in UserQuickFilterSerializer.Meta.fields if field not in ('plan_state', 'plan_priority'))


class FeaturedSubmissionSerializer(serializers.ModelSerializer):
    """User-facing featured submission data; audit decisions are server-owned."""

    user = serializers.CharField(source="user.username", read_only=True)
    source_anime_id = serializers.IntegerField(read_only=True)
    tags = JsonStringListField(required=False)
    tag_colors = JsonStringMapField(required=False)
    poster = serializers.ImageField(required=False, allow_null=True)
    watch_status_display = serializers.CharField(
        source="get_watch_status_display",
        read_only=True,
    )
    audit_status_display = serializers.CharField(
        source="get_audit_status_display",
        read_only=True,
    )

    class Meta:
        model = FeaturedSubmission
        fields = (
            "rating_preferences",
            "id",
            "user",
            "source_anime_id",
            "chinese_title",
            "japanese_title",
            "year",
            "airing_period",
            "studio",
            "episodes",
            "description",
            "baike_url",
            "bangumi_url",
            "watch_status",
            "watch_status_display",
            "score",
            "review",
            "poster",
            "poster_url",
            "tags",
            "tag_colors",
            "audit_status",
            "audit_status_display",
            "created_at",
            "updated_at",
        )
        read_only_fields = (
            "bangumi_url",
            "rating_preferences",
            "id",
            "user",
            "source_anime_id",
            "audit_status",
            "audit_status_display",
            "created_at",
            "updated_at",
        )

    def validate_poster(self, poster):
        return validate_uploaded_image(poster, label="精选专栏海报")

    def validate_tags(self, tags):
        normalized = list(dict.fromkeys(tag.strip() for tag in tags if tag.strip()))
        if len(normalized) > 20:
            raise serializers.ValidationError("标签最多允许 20 个。")
        return normalized

    def validate_tag_colors(self, tag_colors):
        invalid_colors = set(tag_colors.values()) - TAG_COLOR_KEYS
        if invalid_colors:
            raise serializers.ValidationError("标签配色包含不支持的颜色。")
        return tag_colors


class AdminFeaturedSubmissionSerializer(FeaturedSubmissionSerializer):
    """Audit queue payload with submitter information for superusers."""

    submitter = serializers.SerializerMethodField()

    class Meta(FeaturedSubmissionSerializer.Meta):
        fields = FeaturedSubmissionSerializer.Meta.fields + ("submitter",)
        read_only_fields = fields

    def get_submitter(self, submission):
        profile = getattr(submission.user, "profile", None)
        avatar = ""
        if profile and profile.avatar:
            request = self.context.get("request")
            avatar = (
                request.build_absolute_uri(profile.avatar.url)
                if request
                else profile.avatar.url
            )
        return {
            "id": submission.user_id,
            "username": submission.user.username,
            "email": submission.user.email,
            "nickname": profile.nickname if profile else "",
            "avatar": avatar,
        }


class FeaturedSubmissionCreateSerializer(serializers.Serializer):
    anime_id = serializers.IntegerField(min_value=1)


class PublicFeaturedSubmissionSerializer(serializers.ModelSerializer):
    """Public-safe approved-column representation."""

    author_name = serializers.SerializerMethodField()
    author_avatar = serializers.SerializerMethodField()
    watch_status_display = serializers.CharField(
        source="get_watch_status_display",
        read_only=True,
    )

    class Meta:
        model = FeaturedSubmission
        fields = (
            "rating_preferences",
            "id",
            "author_name",
            "author_avatar",
            "chinese_title",
            "japanese_title",
            "year",
            "airing_period",
            "studio",
            "episodes",
            "description",
            "baike_url",
            "bangumi_url",
            "watch_status",
            "watch_status_display",
            "score",
            "review",
            "poster",
            "poster_url",
            "tags",
            "tag_colors",
            "created_at",
            "updated_at",
        )
        read_only_fields = fields

    def get_author_name(self, submission):
        profile = getattr(submission.user, "profile", None)
        if profile and profile.nickname:
            return profile.nickname
        return "手账主理人"

    def get_author_avatar(self, submission):
        profile = getattr(submission.user, "profile", None)
        if not profile or not profile.avatar:
            return ""
        request = self.context.get("request")
        return (
            request.build_absolute_uri(profile.avatar.url)
            if request
            else profile.avatar.url
        )


class UserNotificationSerializer(serializers.ModelSerializer):
    """Notifications are immutable except for the read flag."""

    class Meta:
        model = UserNotification
        fields = ("id", "message", "is_read", "created_at")
        read_only_fields = ("id", "message", "created_at")


class JsonObjectField(serializers.JSONField):
    """Accept a JSON object or a JSON-encoded string from multipart forms."""

    def to_internal_value(self, data):
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except json.JSONDecodeError as error:
                raise serializers.ValidationError("必须是合法的 JSON 对象。") from error

        value = super().to_internal_value(data)
        if not isinstance(value, dict):
            raise serializers.ValidationError("必须是 JSON 对象。")
        return value


class UserAnimeRecordAddSerializer(serializers.Serializer):
    """Create a record from an existing anime or atomically create a new one."""

    anime_id = serializers.PrimaryKeyRelatedField(
        source="existing_anime",
        queryset=Anime.objects.filter(is_active=True),
        required=False,
    )
    anime_data = JsonObjectField(required=False, write_only=True)
    bangumi_url = serializers.CharField(required=False, allow_blank=True, max_length=1000)
    autofill_ticket = serializers.CharField(required=False, allow_blank=True, max_length=2048, write_only=True)
    poster_image = serializers.ImageField(
        required=False,
        allow_null=True,
        write_only=True,
    )
    personal_score = serializers.DecimalField(
        max_digits=3,
        decimal_places=1,
        min_value=Decimal("0.0"),
        max_value=Decimal("10.0"),
        required=False,
        allow_null=True,
    )
    watch_status = serializers.ChoiceField(
        choices=UserAnimeRecord.WatchStatus.choices,
        default=UserAnimeRecord.WatchStatus.PLAN_TO_WATCH,
    )
    watched_eps = serializers.IntegerField(min_value=0, required=False, default=0)
    total_eps = serializers.IntegerField(min_value=0, required=False, default=0)
    review = serializers.CharField(required=False, allow_blank=True, default="")
    custom_tags = serializers.ListField(
        child=serializers.CharField(allow_blank=False),
        required=False,
        default=list,
    )

    def validate_poster_image(self, image):
        return validate_uploaded_image(image, label="海报")

    def validate(self, attrs):
        existing_anime = attrs.get("existing_anime")
        anime_data = attrs.get("anime_data")
        poster_image = attrs.get("poster_image")

        watched_eps = attrs.get("watched_eps", 0)
        total_eps = attrs.get("total_eps", 0)
        if total_eps > 0 and watched_eps > total_eps:
            raise serializers.ValidationError(
                {"watched_eps": "已观看集数不能超过总集数。"},
            )

        if bool(existing_anime) == bool(anime_data):
            raise serializers.ValidationError(
                "anime_id 和 anime_data 必须且只能提供一个。"
            )
        if existing_anime and poster_image:
            raise serializers.ValidationError(
                {"poster_image": "关联已有番剧时不能同时上传新海报。"}
            )

        request = self.context["request"]
        from .journal_sources import normalize_bangumi_url, verify_source_ticket, bangumi_url
        supplied_url = attrs.get('bangumi_url', '')
        attrs['bangumi_url'] = normalize_bangumi_url(supplied_url)
        if attrs.get('autofill_ticket'):
            identity = verify_source_ticket(request.user, attrs['autofill_ticket'])
            if existing_anime and existing_anime.bgm_id and existing_anime.bgm_id != identity:
                raise serializers.ValidationError('录入来源与已有作品身份冲突，请核对后重新选择。')
            if attrs['bangumi_url'] and attrs['bangumi_url'] != bangumi_url(identity):
                raise serializers.ValidationError({'bangumi_url': '链接与本次智能录入来源不同，请重新选择条目。'})
            attrs['_verified_bangumi_id'] = identity
            attrs['bangumi_url'] = bangumi_url(identity)
        if existing_anime and UserAnimeRecord.objects.filter(
            user=request.user,
            anime=existing_anime,
        ).exists():
            raise serializers.ValidationError(
                {"anime_id": "这部番剧已经在你的手账中。"}
            )

        if anime_data:
            payload = dict(anime_data)
            if poster_image:
                payload["poster_image"] = poster_image

            anime_lookup = {
                "chinese_title": str(payload.get("chinese_title", "")).strip(),
                "japanese_title": str(payload.get("japanese_title", "")).strip(),
                "airing_period": str(payload.get("airing_period", "")).strip(),
            }
            matched_anime = None
            if anime_lookup["chinese_title"] and anime_lookup["airing_period"]:
                normalized_chinese_title = normalize_anime_identity(
                    anime_lookup["chinese_title"],
                    strip_book_title_marks=True,
                )
                normalized_japanese_title = normalize_anime_identity(
                    anime_lookup["japanese_title"],
                )
                candidates = [
                    anime
                    for anime in Anime.objects.filter(
                        airing_period=anime_lookup["airing_period"],
                    ).annotate(record_count=Count("user_records"))
                    if normalize_anime_identity(
                        anime.chinese_title,
                        strip_book_title_marks=True,
                    ) == normalized_chinese_title
                    and normalize_anime_identity(
                        anime.japanese_title,
                    ) == normalized_japanese_title
                ]

                owned_candidate_ids = set(
                    UserAnimeRecord.objects.filter(
                        user=request.user,
                        anime_id__in=[anime.pk for anime in candidates],
                    ).values_list("anime_id", flat=True)
                )
                if owned_candidate_ids:
                    raise serializers.ValidationError(
                        {"anime_data": "这部番剧已经在你的手账中。"}
                    )

                if candidates:
                    # Inactive rows include private-only Bangumi imports and
                    # legacy rows retired from the public showcase. They are
                    # still valid shared identities and can safely back a new
                    # user's isolated private metadata snapshot.
                    matched_anime = max(
                        candidates,
                        key=lambda anime: (
                            anime.is_active,
                            anime.record_count,
                            -anime.pk,
                        ),
                    )

            if matched_anime is not None:
                if poster_image:
                    raise serializers.ValidationError(
                        {
                            "poster_image": (
                                "该番剧已存在于公共资料库，请直接关联已有条目，"
                                "加入手账后可在私人编辑页面上传专属海报。"
                            )
                        }
                    )
                if UserAnimeRecord.objects.filter(
                    user=request.user,
                    anime=matched_anime,
                ).exists():
                    raise serializers.ValidationError(
                        {"anime_data": "这部番剧已经在你的手账中。"}
                    )

                private_metadata_serializer = PrivateAnimeMetadataSerializer(
                    matched_anime,
                    data=payload,
                    partial=True,
                    context=self.context,
                )
                private_metadata_serializer.is_valid(raise_exception=True)
                attrs["existing_anime"] = matched_anime
                attrs["_private_metadata"] = (
                    private_metadata_serializer.validated_data
                )
                return attrs

            anime_serializer = AnimeSerializer(
                data=payload,
                context=self.context,
            )
            anime_serializer.is_valid(raise_exception=True)
            attrs["_anime_serializer"] = anime_serializer

        return attrs

    def create(self, validated_data):
        request = self.context["request"]
        source_url = validated_data.pop('bangumi_url', '')
        source_id = validated_data.pop('_verified_bangumi_id', None)
        validated_data.pop('autofill_ticket', None)
        anime_serializer = validated_data.pop("_anime_serializer", None)
        private_metadata = validated_data.pop("_private_metadata", None)
        validated_data.pop("anime_data", None)
        validated_data.pop("poster_image", None)
        anime = validated_data.pop("existing_anime", None)
        created_anime = anime is None
        if anime is None:
            anime = anime_serializer.save()
        if source_id and anime.bgm_id and source_id != anime.bgm_id:
            raise serializers.ValidationError('录入来源与已有作品身份冲突，请重新核对。')
        from .journal_sources import bangumi_url
        known_id = source_id or anime.bgm_id
        if source_url and known_id and source_url != bangumi_url(known_id):
            raise serializers.ValidationError({'bangumi_url': '链接与已有作品身份不一致，请先核对标准作品。'})

        source_metadata = (
            anime_serializer.validated_data
            if created_anime and anime_serializer is not None
            else private_metadata
        )
        source_poster_url = (
            source_metadata.get("poster_url", "") if source_metadata else ""
        )
        downloaded_poster = None
        if source_poster_url:
            try:
                downloaded_poster = MetadataScraper.download_bangumi_poster(
                    source_poster_url,
                )
                # Persist a newly created Anime before UserAnimeRecord.save()
                # snapshots its metadata into the user's private fields.
                if created_anime and downloaded_poster is not None:
                    anime.poster_image.save(
                        downloaded_poster.name,
                        downloaded_poster,
                        save=True,
                    )
            except Exception as exc:  # Remote/storage errors are non-fatal.
                downloaded_poster = None
                logger.warning(
                    "Bangumi poster persistence failed for anime_id=%s: %s",
                    anime.pk,
                    exc,
                )

        record = UserAnimeRecord.objects.create(
            user=request.user,
            anime=anime,
            private_bangumi_url=source_url,
            verified_bangumi_id=source_id,
            **validated_data,
        )
        if private_metadata:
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
                "base_tags": "private_base_tags",
            }
            updated_fields = ["metadata_initialized"]
            for source_field, target_field in metadata_field_map.items():
                if source_field not in private_metadata:
                    continue
                setattr(record, target_field, private_metadata[source_field])
                updated_fields.append(target_field)
            record.metadata_initialized = True
            record.save(update_fields=updated_fields)

        # Bangumi image URLs are often inaccessible to clients in mainland
        # China. Download once on the backend and let the configured default
        # storage persist it (Cloudflare R2 in production, local media in dev).
        # Existing shared Anime rows must never be mutated for another user,
        # so matched records receive an isolated private image instead.
        if not created_anime and downloaded_poster is not None:
            try:
                if not record.private_poster_image:
                    record.private_poster_image.save(
                        downloaded_poster.name,
                        downloaded_poster,
                        save=True,
                    )
            except Exception as exc:  # Storage errors must not abort record creation.
                logger.warning(
                    "Bangumi private poster persistence failed for anime_id=%s: %s",
                    anime.pk,
                    exc,
                )

        initialize_record_tag_colors(record=record, user=request.user)
        publish_new_showcase_record(record=record, created=True)
        return record
