#!/usr/bin/env python3
"""Generate an empty first-install input without reading any prior state."""

import hashlib
import json
import sys
from pathlib import Path


def canonical_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def main():
    chime = {
        "schemaVersion": 1,
        "slots": [
            {
                "slotId": f"slot-{index}",
                "enabled": False,
                "paused": True,
                "preset": "5",
                "minutes": 5,
                "earlySeconds": 0,
            }
            for index in range(1, 6)
        ],
        "voiceEnabled": False,
        "selectedVoiceURI": "",
        "notifyEnabled": False,
        "legacyImport": {"status": "defaults", "sourceVersion": None},
    }
    snapshot = {
        "schemaVersion": 1,
        "protocolVersion": 2,
        "canonicalRevision": 0,
        "configHash": hashlib.sha256(canonical_json(chime).encode("utf-8")).hexdigest(),
        "chime": chime,
        "appliedAt": 0,
    }
    with Path(sys.argv[1]).open("x", encoding="utf-8") as destination:
        destination.write(canonical_json(snapshot) + "\n")


if __name__ == "__main__":
    main()
