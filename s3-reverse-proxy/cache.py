from __future__ import annotations

import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Dict, Optional


@dataclass(frozen=True)
class CachedAsset:
    content: bytes
    content_type: str
    headers: Dict[str, str]
    expires_at: float


class LRUCache:
    """Thread-safe byte-bounded LRU + TTL cache for S3 static assets (Nginx proxy_cache equivalent)."""

    def __init__(self, max_bytes: int = 128 * 1024 * 1024, max_item_bytes: int = 5 * 1024 * 1024) -> None:
        self._lock = threading.Lock()
        self._store: OrderedDict[str, CachedAsset] = OrderedDict()
        self._max_bytes = max_bytes
        self._max_item_bytes = max_item_bytes
        self._current_bytes = 0

    def get(self, key: str) -> Optional[CachedAsset]:
        now = time.monotonic()
        with self._lock:
            item = self._store.get(key)
            if item is None:
                return None
            if item.expires_at <= now:
                self._remove_key_unlocked(key)
                return None
            self._store.move_to_end(key)
            return item

    def set(
        self,
        key: str,
        content: bytes,
        content_type: str,
        headers: Dict[str, str],
        ttl_seconds: int,
    ) -> None:
        size = len(content)
        if size == 0 or size > self._max_item_bytes or ttl_seconds <= 0:
            return

        entry = CachedAsset(
            content=content,
            content_type=content_type,
            headers=headers,
            expires_at=time.monotonic() + ttl_seconds,
        )

        with self._lock:
            if key in self._store:
                self._remove_key_unlocked(key)

            while self._current_bytes + size > self._max_bytes and self._store:
                _, evicted = self._store.popitem(last=False)
                self._current_bytes = max(0, self._current_bytes - len(evicted.content))

            self._store[key] = entry
            self._current_bytes += size

    def purge_prefix(self, prefix: str) -> int:
        with self._lock:
            keys_to_delete = [k for k in self._store if k.startswith(prefix)]
            for key in keys_to_delete:
                self._remove_key_unlocked(key)
            return len(keys_to_delete)

    def stats(self) -> Dict[str, int]:
        with self._lock:
            return {
                "entries": len(self._store),
                "bytes": self._current_bytes,
                "max_bytes": self._max_bytes,
            }

    def _remove_key_unlocked(self, key: str) -> None:
        item = self._store.pop(key, None)
        if item is not None:
            self._current_bytes = max(0, self._current_bytes - len(item.content))
