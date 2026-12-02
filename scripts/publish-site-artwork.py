"""Prepare the two approved site illustrations; publish only with --publish.

No Django initialization or database access. Credentials stay in process memory.
New R2 keys are content addressed; existing objects must have matching hashes.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
from urllib.request import getproxies

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    "home": ("koisinu", ROOT / "frontend/public/koisinu.png"),
    "universe": ("iroha-kaguya", ROOT / "iroha-kaguya.png"),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def prepare():
    output = ROOT / "frontend/public/artwork"
    output.mkdir(exist_ok=True)
    manifest, objects = {}, []
    for name, (slug, path) in SOURCES.items():
        original = path.read_bytes()
        source_hash = digest(original)
        prefix = f"site-artwork/{slug}/{source_hash[:16]}"
        objects.append((f"{prefix}/original.png", original, "image/png", source_hash))
        with Image.open(io.BytesIO(original)) as source:
            image = ImageOps.exif_transpose(source).convert("RGBA")
            width, height = image.size
            variants = []
            for target in (480, 960, 1440):
                size = (target, round(height * target / width))
                resized = image.resize(size, Image.Resampling.LANCZOS)
                buffer = io.BytesIO()
                resized.save(buffer, "WEBP", quality=86, method=6)
                data = buffer.getvalue()
                file_name = f"{slug}-{source_hash[:16]}-{target}.webp"
                (output / file_name).write_bytes(data)
                key = f"{prefix}/{target}.webp"
                variants.append({"width": target, "bytes": len(data), "sha256": digest(data),
                                 "src": f"https://media.xh-anime.com/{key}",
                                 "fallback": f"/artwork/{file_name}"})
                objects.append((key, data, "image/webp", source_hash))
        manifest[name] = {"width": width, "height": height, "sourceSha256": source_hash,
                          "credit": "X：@yng_hoti", "original": f"https://media.xh-anime.com/{prefix}/original.png",
                          "variants": variants}
    manifest_path = ROOT / "frontend/src/data/siteArtwork.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest, objects


def publish(objects, proxy):
    import boto3
    import environ
    import httpx
    from botocore.config import Config
    from botocore.exceptions import ClientError

    env = environ.Env()
    environ.Env.read_env(ROOT / ".env")
    domain = env("AWS_S3_CUSTOM_DOMAIN", default="").removeprefix("https://").rstrip("/")
    if domain != "media.xh-anime.com":
        raise RuntimeError("Expected the approved media.xh-anime.com public domain")
    config = {"region_name": "auto", "signature_version": "s3v4", "connect_timeout": 5,
              "read_timeout": 15, "retries": {"max_attempts": 2, "mode": "standard"}}
    if proxy:
        config["proxies"] = {"https": proxy}
    client = boto3.client("s3", endpoint_url=env("AWS_S3_ENDPOINT_URL"),
                          aws_access_key_id=env("AWS_ACCESS_KEY_ID"),
                          aws_secret_access_key=env("AWS_SECRET_ACCESS_KEY"), config=Config(**config))
    bucket = env("AWS_STORAGE_BUCKET_NAME")
    report = []
    with httpx.Client(timeout=httpx.Timeout(20, connect=5), follow_redirects=False,
                      trust_env=False, proxy=proxy) as public:
        for key, data, mime, source_hash in objects:
            sha = digest(data)
            try:
                existing = client.head_object(Bucket=bucket, Key=key)
            except ClientError as error:
                if str(error.response.get("Error", {}).get("Code")) not in {"404", "NoSuchKey", "NotFound"}:
                    raise
                existing = None
            if existing:
                if existing.get("Metadata", {}).get("sha256") != sha or existing["ContentLength"] != len(data):
                    raise RuntimeError(f"Immutable object differs: {key}")
            else:
                client.put_object(Bucket=bucket, Key=key, Body=data, ContentType=mime,
                                  CacheControl="public, max-age=31536000, immutable",
                                  Metadata={"sha256": sha, "source-sha256": source_hash})
            url = f"https://{domain}/{key}"
            response = public.get(url, headers={"Origin": "https://xh-anime.com"})
            response.raise_for_status()
            if digest(response.content) != sha:
                raise RuntimeError(f"Public content hash differs: {key}")
            with Image.open(io.BytesIO(response.content)) as decoded:
                decoded.verify()
            report.append({"url": url, "bytes": len(data), "sha256": sha,
                           "public_status": response.status_code,
                           "cors": response.headers.get("access-control-allow-origin", ""),
                           "content_type": response.headers.get("content-type", "")})
            print(f"Verified {key}: {len(data)} bytes", flush=True)
    report_path = ROOT / ".tools/site-artwork/verification.json"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--publish", action="store_true", help="Upload and verify only these approved illustrations")
    parser.add_argument("--system-proxy", action="store_true", help="Use the explicitly selected Windows HTTPS proxy")
    args = parser.parse_args()
    manifest, objects = prepare()
    print(json.dumps({name: {"source_size": [art["width"], art["height"]],
                            "webp_bytes": [v["bytes"] for v in art["variants"]]}
                      for name, art in manifest.items()}, ensure_ascii=False), flush=True)
    if args.publish:
        publish(objects, getproxies().get("https") if args.system_proxy else None)
