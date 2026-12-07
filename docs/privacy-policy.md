# Flow Privacy Policy

Last updated: December 7, 2026

This policy explains what information Flow handles and where it goes. Flow is a planner app for
desktop and phone.

## Without sync

Flow keeps your plans in files on your own device. If you do not turn on sync, Flow does not send
your plans anywhere, except to Anthropic when you use an AI feature (see below).

## What sync sends

When you turn on sync, Flow sends the following to the Flow sync server so your devices can share
the same plans:

- The content of your synced Flow files: projects, tasks, the parking lot, day plans, calendar
  items, weekly reviews and notes.
- The space ID, a random code that identifies your set of synced devices.
- A one-way hash of your pairing code's secret, so the server can check that a device is allowed to
  join. The secret itself is never stored on the server.

Sync does not use an account. Flow does not ask for your name, e-mail address or phone number.
Files that Flow does not sync, such as its issue log and deleted projects, stay on your device.

## Where it is stored

The sync server runs on Cloudflare, a cloud hosting provider. Your synced data is stored there so
that a device that was offline can catch up later. Your data is protected by your pairing code:
anyone who has the code can read and change the synced plans, so keep it private. Your data is not
end-to-end encrypted.

Like any website, Cloudflare's network sees your device's IP address when Flow connects. Flow uses
it only to limit how often sync spaces can be created or their pairing code changed. Flow does not
store it with your plans.

## No analytics

Flow does not use analytics or tracking. The sync server does not log the content of your plans or
your pairing code.

## Claude AI features

If you add your own Claude API key and press an AI button, Flow sends the data needed for that
request directly to Anthropic. This happens only when you press the button and does not go through
the Flow sync server.

## How to delete your data

- On each device, choose Stop syncing in Flow's settings. Your files stay on your device.
- To delete the data stored on the sync server, contact us with your space ID: the middle part
  of your pairing code (between the two dots). Never send the whole pairing code. We delete the
  server data on request.

## Children

Flow is not directed to children under 13, and we do not knowingly collect information from them.

## Changes

If this policy changes, we will update this page and the date at the top.

## Contact

Contact: <owner e-mail to be added before release>
