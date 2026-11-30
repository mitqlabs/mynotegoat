#!/bin/bash
# Run on a Mac (macOS 12+) that is signed into iCloud, from the repo root:
#   bash tools/sign-shortcuts.sh
# iPhone will not import an unsigned shortcut. `shortcuts sign` is not on Linux,
# and it is not part of the Vercel build. Filling a device code into a signed
# file breaks the signature.
# Best import is an iCloud link in NOTEGOAT_SHORTCUT_ICLOUD_URL:
#   1. On the iPhone, open Safari.
#   2. Go to https://www.mynotegoat.com/api/shortcuts/NoteGoat.shortcut
#   3. Tap Open in Shortcuts, then Add Shortcut.
#   4. In Shortcuts, open NoteGoat, tap Share, tap Copy iCloud Link.
#   5. Put that https://www.icloud.com/shortcuts/... link in Vercel as NOTEGOAT_SHORTCUT_ICLOUD_URL.
set -e
cd "$(dirname "$0")/../public/shortcuts"
for n in Send-Reminders Send-Reminders-Now; do
  shortcuts sign --mode anyone --input "$n.shortcut" --output "$n.signed.shortcut"
  echo "Signed: public/shortcuts/$n.signed.shortcut"
done
# Generic NoteGoat shortcut. The device code is an Import Question, not inside the file.
# Sign again whenever NoteGoat.unsigned.shortcut changes. iPhones keep the old
# copy until someone adds this new file. Signing on Linux, or editing the
# signed bytes, breaks the signature.
shortcuts sign --mode anyone --input NoteGoat.unsigned.shortcut --output NoteGoat.shortcut
echo "Signed: public/shortcuts/NoteGoat.shortcut"
echo "On the iPhone, add this file again. The 9:00 AM automation must run this new NoteGoat."
