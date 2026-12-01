"""Bounded official image lookup, thread-local connections and avatar derivatives."""
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import io
import threading
import time
from urllib.parse import urlsplit
import requests
from PIL import Image, ImageOps
from django.core.files.base import ContentFile
from anime.journal_posters import canonical
from anime.utils.scraper import MetadataScraper


class AvatarError(Exception):
    def __init__(self,code,delay=0):
        self.code=code;self.delay=delay
        super().__init__(code)


def retry_seconds(value):
    try:return max(1,min(86400,int(value)))
    except (TypeError,ValueError):
        try:return max(1,min(86400,int((parsedate_to_datetime(value)-datetime.now(timezone.utc)).total_seconds())))
        except (TypeError,ValueError,OverflowError):return 60


class RateGate:
    def __init__(self,interval=0.4):
        self.interval=interval;self.next=0;self.blocked_until=0;self.lock=threading.Lock()

    def wait(self):
        with self.lock:
            delay=max(0,self.next-time.monotonic())
            if delay>60:raise AvatarError('upstream_cooldown',int(delay))
            self.next=max(self.next,time.monotonic())+self.interval
        if delay:time.sleep(delay)
        # A different worker may have received 429 after this slot was reserved.
        while True:
            with self.lock:blocked=self.blocked_until-time.monotonic()
            if blocked<=0:return
            if blocked>60:raise AvatarError('upstream_cooldown',int(blocked))
            time.sleep(min(1,blocked))

    def cooldown(self,seconds):
        with self.lock:
            self.blocked_until=max(self.blocked_until,time.monotonic()+seconds)
            self.next=max(self.next,self.blocked_until)

    def remaining(self):
        with self.lock:return max(0,self.blocked_until-time.monotonic())


class AvatarHTTP:
    def __init__(self,gate):
        self.gate=gate
        self.session=requests.Session()
        self.session.headers.update({'User-Agent':MetadataScraper.USER_AGENT})

    def close(self):self.session.close()

    def lookup(self,pid):
        self.gate.wait()
        try:
            with self.session.get(f'https://api.bgm.tv/v0/persons/{pid}/image',params={'type':'medium'},
                    timeout=(5,15),stream=True,allow_redirects=False) as response:
                if response.status_code==404:return 'not_found',''
                if response.status_code==429:
                    delay=retry_seconds(response.headers.get('Retry-After'))
                    self.gate.cooldown(delay);raise AvatarError('upstream_429',delay)
                if response.status_code!=302:raise AvatarError(f'upstream_http_{response.status_code}')
                url=canonical(response.headers.get('Location',''))
                if not url:raise AvatarError('untrusted_image_url')
                if urlsplit(url).path.lower().startswith(('/img/no_icon','/img/no_image')):return 'no_image',''
                return 'image',url
        except requests.RequestException as error:raise AvatarError(type(error).__name__) from None

    def image(self,url,person_type):
        candidates=[url]
        proxy=MetadataScraper._proxy_image_url(url)
        if proxy!=url:candidates.append(proxy)
        last=None
        for candidate in candidates:
            try:
                with self.session.get(candidate,headers={'User-Agent':MetadataScraper.BROWSER_USER_AGENT},
                        timeout=(5,15),stream=True,allow_redirects=False) as response:
                    if response.status_code!=200:raise AvatarError(f'image_http_{response.status_code}')
                    body=bytearray()
                    for chunk in response.iter_content(65536):
                        body.extend(chunk)
                        if len(body)>5*1024**2:raise AvatarError('image_too_large')
                result=derivative(bytes(body),person_type)
                return result,len(body)
            except (requests.RequestException,AvatarError,OSError,ValueError) as error:last=error
        raise last if isinstance(last,AvatarError) else AvatarError(type(last).__name__)


def derivative(content,person_type):
    try:
        with Image.open(io.BytesIO(content)) as image:
            if image.format not in ('JPEG','PNG','WEBP','GIF') or image.width*image.height>16*1024**2:
                raise AvatarError('invalid_image')
            image.verify()
        with Image.open(io.BytesIO(content)) as image:
            image.seek(0)
            image=ImageOps.exif_transpose(image)
            image=image.convert('RGBA' if image.mode in ('RGBA','LA','P') else 'RGB')
            image.thumbnail((512,512) if person_type==2 else (384,384),Image.Resampling.LANCZOS)
            output=io.BytesIO();image.save(output,format='WEBP',quality=85,method=4)
        return ContentFile(output.getvalue(),name='avatar.webp')
    except (OSError,ValueError,Image.DecompressionBombError) as error:raise AvatarError('invalid_image') from error
