#!/bin/sh

set -eu

# The owner's iPhone 14 Plus. Its display name and position in the list can change.
default_udid=00008110-001A69110CC1401E
requested=${DEVICE_UDID:-$default_udid}

if [ "${XCTRACE_DEVICES_OUTPUT+x}" = x ]; then
  devices="$XCTRACE_DEVICES_OUTPUT"
elif ! devices="$(xcrun xctrace list devices 2>/dev/null)"; then
  echo "error: unable to list connected devices. Check Xcode and connect the selected iPhone." >&2
  exit 1
fi

# xctrace also lists offline hardware and simulators under separate headings.
# Match the final identifier exactly, never a display name or a partial ID.
udid="$(
  printf '%s\n' "$devices" | LC_ALL=C awk -v requested="$requested" '
    /^== / { connected = ($0 ~ /^== Devices ==[[:space:]]*$/); next }
    tolower($0) ~ /\((disconnected|unavailable|offline)\)/ { next }
    connected && toupper($NF) == "(" toupper(requested) ")" {
      id = substr($NF, 2, length($NF) - 2)
      if ((length(id) == 25 && id ~ /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}$/) ||
          (length(id) == 40 && id ~ /^[0-9A-Fa-f]+$/)) {
        print id
        exit
      }
    }
  '
)"

if [ -z "$udid" ]; then
  if [ "$requested" = "$default_udid" ]; then
    echo "error: connect the default iPhone 14 Plus and trust this Mac before continuing." >&2
  else
    echo "error: connect the explicitly selected physical iPhone and trust this Mac before continuing." >&2
  fi
  exit 1
fi

printf '%s\n' "$udid"
