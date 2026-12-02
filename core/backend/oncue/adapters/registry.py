"""Entry-point based plugin auto-discovery across all 8 standard SPI groups."""

from __future__ import annotations

from dataclasses import dataclass, field
from importlib.metadata import entry_points
from typing import Any

SPI_GROUPS: tuple[str, ...] = (
    "oncue.adapters.channel",
    "oncue.adapters.llm",
    "oncue.adapters.calendar",
    "oncue.parsers.ingest",
    "oncue.hooks.domain",
    "oncue.storage.backend",
    "oncue.storage.blob",
    "oncue.extensions.commercial",
)


@dataclass
class PluginRegistry:
    channels: dict[str, Any] = field(default_factory=dict)
    llm_providers: dict[str, Any] = field(default_factory=dict)
    calendars: dict[str, Any] = field(default_factory=dict)
    parsers: dict[str, Any] = field(default_factory=dict)
    hooks: dict[str, Any] = field(default_factory=dict)
    storage_backends: dict[str, Any] = field(default_factory=dict)
    blob_storages: dict[str, Any] = field(default_factory=dict)
    commercial_extensions: dict[str, Any] = field(default_factory=dict)

    def snapshot_names(self) -> dict[str, list[str]]:
        return {
            "channels": sorted(self.channels.keys()),
            "llm_providers": sorted(self.llm_providers.keys()),
            "calendars": sorted(self.calendars.keys()),
            "parsers": sorted(self.parsers.keys()),
            "hooks": sorted(self.hooks.keys()),
            "storage_backends": sorted(self.storage_backends.keys()),
            "blob_storages": sorted(self.blob_storages.keys()),
            "commercial_extensions": sorted(self.commercial_extensions.keys()),
        }


def discover_plugins(*, include_commercial: bool = True) -> PluginRegistry:
    reg = PluginRegistry()
    group_map = {
        "oncue.adapters.channel": reg.channels,
        "oncue.adapters.llm": reg.llm_providers,
        "oncue.adapters.calendar": reg.calendars,
        "oncue.parsers.ingest": reg.parsers,
        "oncue.hooks.domain": reg.hooks,
        "oncue.storage.backend": reg.storage_backends,
        "oncue.storage.blob": reg.blob_storages,
        "oncue.extensions.commercial": reg.commercial_extensions,
    }
    eps = entry_points()
    for group_name, bucket in group_map.items():
        if group_name == "oncue.extensions.commercial" and not include_commercial:
            continue
        for ep in eps.select(group=group_name):
            try:
                loaded = ep.load()
                bucket[ep.name] = loaded
            except Exception:
                continue
    return reg
