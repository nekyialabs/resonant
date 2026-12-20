#!/usr/bin/env python3
"""Write the SideStore/AltStore source file that tells phones about a new build of the app.

    python3 scripts/make-source.py <ipa> <download-url> <version> <build> <notes> [release|preview] > source.json

SideStore reads the source from a fixed web address, checks the first entry under "versions",
and offers the update when its version or build number differs from what is installed.
Format: https://faq.altstore.io/developers/make-a-source
"""
import datetime
import json
import os
import sys

ipa, url, version, build, notes = sys.argv[1:6]
preview = len(sys.argv) > 6 and sys.argv[6] == "preview"

source = {
    # The two sources need different identifiers so someone can add both to SideStore.
    "name": "Resonant (preview builds)" if preview else "Resonant",
    "identifier": "com.nekyialabs.resonant.source" + (".preview" if preview else ""),
    "subtitle": "A home for your Claude Code agent, on your iPhone.",
    "website": "https://github.com/nekyialabs/resonant",
    "tintColor": "C9A87C",
    "apps": [
        {
            "name": "Resonant",
            "bundleIdentifier": "com.nekyialabs.resonant",
            "developerName": "Nekyia Labs",
            "subtitle": "Your Resonant, native on iPhone.",
            "localizedDescription": "The iPhone app for Resonant, the home where your Claude Code agent lives. "
            "It connects to a Resonant you already run on your own computer or server.",
            "iconURL": "https://raw.githubusercontent.com/nekyialabs/resonant/main/ios/Resonant/Assets.xcassets/AppIcon.appiconset/AppIcon.png",
            "tintColor": "C9A87C",
            "category": "developer",
            "versions": [
                {
                    "version": version,
                    "buildVersion": build,
                    "date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "localizedDescription": notes,
                    "downloadURL": url,
                    "size": os.path.getsize(ipa),
                    "minOSVersion": "26.0",
                }
            ],
            "appPermissions": {
                "entitlements": [],
                "privacy": {
                    "NSCameraUsageDescription": "To read the code Resonant shows when you connect this iPhone, and to take pictures for a chat.",
                    "NSMicrophoneUsageDescription": "To record voice notes for your agent.",
                    "NSPhotoLibraryUsageDescription": "To send pictures from your library to a chat.",
                    "NSFaceIDUsageDescription": "To lock Resonant behind Face ID when you turn that on.",
                },
            },
        }
    ],
    "news": [],
}

json.dump(source, sys.stdout, indent=2)
sys.stdout.write("\n")
