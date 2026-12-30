#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MACOS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${MACOS_DIR}/.." && pwd)"
CONFIG="${1:-release}"

# Sync shared datasets into SwiftPM resources before building
cp "${REPO_ROOT}/shared/icao_types.json" "${MACOS_DIR}/Sources/FlyoverCore/Resources/icao_types.json"
cp "${REPO_ROOT}/shared/airlines.json" "${MACOS_DIR}/Sources/FlyoverCore/Resources/airlines.json"

echo "Building FlyoverApp (${CONFIG})..."
cd "${MACOS_DIR}"
swift build -c "${CONFIG}"

BIN_DIR="$(swift build -c "${CONFIG}" --show-bin-path)"
APP_DIR="${MACOS_DIR}/build/Flyover.app"
CONTENTS_DIR="${APP_DIR}/Contents"
MACOS_BIN_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"

rm -rf "${APP_DIR}"
mkdir -p "${MACOS_BIN_DIR}" "${RESOURCES_DIR}"

cp "${BIN_DIR}/FlyoverApp" "${MACOS_BIN_DIR}/Flyover"

# Copy SwiftPM resource bundle(s) into both app root and Contents/Resources so Bundle.module resolves cleanly
for bundle in "${BIN_DIR}"/*.bundle; do
  if [ -d "${bundle}" ]; then
    cp -R "${bundle}" "${RESOURCES_DIR}/"
  fi
done

cat > "${CONTENTS_DIR}/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>en</string>
    <key>CFBundleExecutable</key>
    <string>Flyover</string>
    <key>CFBundleIdentifier</key>
    <string>com.flyover.desktop</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>Flyover</string>
    <key>CFBundleDisplayName</key>
    <string>Flyover</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>0.1.0</string>
    <key>CFBundleVersion</key>
    <string>1</string>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>NSLocationUsageDescription</key>
    <string>Flyover uses your approximate location to identify aircraft flying overhead.</string>
    <key>NSLocationWhenInUseUsageDescription</key>
    <string>Flyover uses your approximate location to identify aircraft flying overhead.</string>
</dict>
</plist>
EOF

echo "Created ${APP_DIR}"
echo "Launch with: open \"${APP_DIR}\""
