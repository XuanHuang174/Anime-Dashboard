"""Private, checksummed public-source artifacts; no local disk dependency."""
import hashlib
import json
import re

import boto3
from botocore.config import Config

MAX_ARTIFACT = 64 * 1024 * 1024


class ArtifactStore:
    def __init__(self, *, endpoint, bucket, access_key, secret_key):
        self.bucket = bucket
        self.client = boto3.client('s3', endpoint_url=endpoint, region_name='auto',
            aws_access_key_id=access_key, aws_secret_access_key=secret_key,
            config=Config(connect_timeout=5, read_timeout=20, retries={'total_max_attempts':1}))

    @staticmethod
    def checked_key(key):
        if not re.fullmatch(r'airing-sync/v1/[a-zA-Z0-9_./-]{1,220}', key) or '..' in key:
            raise ValueError('Invalid airing artifact key')
        return key

    def put(self, key, raw):
        key = self.checked_key(key)
        if not isinstance(raw, bytes) or len(raw) > MAX_ARTIFACT:
            raise ValueError('Airing artifact exceeds bound')
        checksum = hashlib.sha256(raw).hexdigest()
        self.client.put_object(Bucket=self.bucket, Key=key, Body=raw,
            ContentType='application/octet-stream', Metadata={'sha256':checksum})
        return {'key':key, 'sha256':checksum}

    def get(self, ref):
        key = self.checked_key(ref['key'])
        result = self.client.get_object(Bucket=self.bucket, Key=key)
        body = result['Body']
        try:
            if result['ContentLength'] > MAX_ARTIFACT:
                raise ValueError('Airing artifact exceeds bound')
            raw = body.read(MAX_ARTIFACT + 1)
        finally:
            body.close()
        if len(raw) > MAX_ARTIFACT or hashlib.sha256(raw).hexdigest() != ref['sha256']:
            raise ValueError('Airing artifact checksum mismatch')
        return raw

    def put_json(self, key, value):
        return self.put(key, json.dumps(value,ensure_ascii=False,separators=(',',':')).encode())

    def get_json(self, ref):
        return json.loads(self.get(ref))
