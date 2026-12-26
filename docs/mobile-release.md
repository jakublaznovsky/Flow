# Releasing the phone apps

This is the owner's guide to putting Flow on Google Play and the App Store. No programming is
needed, but there are many small steps. Do them in this order; each part says when it is done.

**What has been tested, and what has not.** The phone screens are tested automatically in a
desktop browser that imitates a phone, together with a real sync server. The Android and iOS apps
themselves have **never been built or run**, not on a phone and not in a simulator. The signing,
the TestFlight upload and everything the phone itself does (camera, keyboard, secure storage,
back button, going to the background) are untested. Expect the first builds to need fixes, and do
not release before the checklist in part 9 has passed on real phones.

You need a computer with a browser. Parts 5 and 6 also use **Git Bash**, a text window that comes
with Git for Windows (https://git-scm.com). On a Mac, use Terminal.

## 1. Turn on sync first

The phone app has no files of its own: everything in it comes through sync. Built without a sync
server address it shows only a title.

1. Follow **Setting up the sync server** in the [README](../README.md), up to and including the
   repository variable `SYNC_URL`. It must start with `https://`.
2. Replace the last line of [privacy-policy.md](privacy-policy.md) with a real contact e-mail.
   Both stores ask for the policy's address, and the policy promises to delete data on request.
3. Open `<your SYNC_URL>/privacy` in a browser.

Done when that page shows the policy with your e-mail, and two computers sync with each other.

## 2. Make a first test build (no accounts needed)

1. On GitHub open **Actions → Mobile → Run workflow** and run it on `main`.
2. Wait for both jobs, `android` and `ios`. Without the secrets of parts 5 and 6 they show a
   notice and skip the signed builds. That is expected.
3. Open the finished run and download **app-debug.apk** under Artifacts. Unzip it, copy the
   `.apk` file to an Android phone and open it there. Android asks you to allow installing from
   this source.

The iOS job only proves that the app compiles. An iPhone needs part 6.

**Before you install another version on an Android phone, uninstall the Flow that is there.** Every
test build is signed with a new throwaway key, and Android refuses to put one over another, or the
Google Play version over a test build. Uninstalling deletes Flow's data on that phone, so:

1. On the phone, open Flow's Settings and wait until it says **Synced**.
2. Have the pairing code ready on the computer (**Settings → Sync → Show code**). If the phone has
   no computer to sync with, save the code from the phone's own Settings first.
3. Uninstall Flow, install the new version and enter the code. Your plans come back through sync.

**After the first iOS job that succeeds**, keep the exact versions of the iPhone libraries it used:
download the artifact **Podfile.lock**, unzip it, put the file at `mobile/ios/App/Podfile.lock` and
commit it. Later builds then use the same versions. When a phone plugin is updated in
`package.json`, delete the file, commit, and do this again.

The Android job also runs by itself when the app changes on `main`. The iOS job runs only when you
start it, because macOS minutes use up a private repository's free minutes ten times as fast.
Signed builds (parts 5 and 6) are made only when the workflow runs on `main`.

Done when Flow opens on an Android phone and shows "Flow syncs with your computer."

## 3. Open the two developer accounts

| Account | Where | Price |
| --- | --- | --- |
| Google Play Console | https://play.google.com/console/signup | One payment. Check the current price. |
| Apple Developer Program | https://developer.apple.com/programs/enroll/ | Every year. Check the current price. |

- Choose a **personal / individual** account in both. The store then shows your own legal name as
  the seller. Read what else each store shows publicly about you before you agree.
- Both check your identity, which can take days.
- Google has asked new personal accounts to run a **closed test with at least 12 testers for 14
  days in a row** before an app may be published. Check the
  [current rule](https://support.google.com/googleplay/android-developer/answer/14151465) and
  start looking for testers early.
- If you stop paying Apple, the app leaves the App Store.

Done when you can sign in to Play Console and to App Store Connect
(https://appstoreconnect.apple.com).

## 4. Register the app and give it a real icon

The app's id is `com.flowplanner.app`. It can never change after the first release.

- **Google:** Play Console → **Create app**. Name **Flow Planner**, English (United States), App,
  Free. The id is taken from the first file you upload.
- **Apple:** https://developer.apple.com/account → **Identifiers → + → App IDs → App**. Bundle ID,
  explicit: `com.flowplanner.app`. No capabilities need ticking. Then App Store Connect →
  **Apps → + → New App**: iOS, name **Flow Planner**, English (U.S.), that bundle ID, and any SKU,
  for example `flow-planner`.

If either store says the id or the name is taken, stop. The id has to be changed in the code
before any release.

**The icon.** Flow has no icon of its own yet. The desktop app uses the logo of Tauri and the phone
apps the logo of Capacitor, the tools they are built with. The stores need your own:

1. Get one square PNG of at least 1024 × 1024 pixels, without transparency and without rounded
   corners (the phones round them).
2. Save it as `mobile/assets/logo.png` in the project.
3. In the project folder run:
   ```
   cd mobile
   npx @capacitor/assets generate --ios --android
   ```
   It writes all sizes, and the start screens, into `mobile/ios` and `mobile/android`. This command
   was tried on a copy of the project with a test picture.
4. For the desktop app, from the project folder:
   `npm run tauri icon mobile/assets/logo.png`. If this also makes `ios` and `android` folders under
   `src-tauri/icons`, delete those two.
5. Commit the changed pictures.

Done when a new test build shows your icon on the phone (uninstall the earlier Flow first, see
part 2).

## 5. Android signing: four secrets

Every Android release is signed with your **upload key**. Never put this key, or any file made in
parts 5 and 6, into the project or a chat. Keep them in a password manager. `.gitignore` refuses
the usual file types, but that is only a safety net. Work in a folder outside the project.

Open Git Bash and run these lines one at a time. The second asks for a password: invent a long one
with letters and digits, and save it. Nothing appears while you type.

```
mkdir -p ~/flow-keys && cd ~/flow-keys
read -rsp "Password: " PW; export PW
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:4096 -sha256 -days 10950 -nodes -subj "/CN=Flow Planner" -keyout upload.key -out upload.crt
openssl pkcs12 -export -inkey upload.key -in upload.crt -name flow-upload -out flow-upload.p12 -passout env:PW
base64 flow-upload.p12 | tr -d '\n' > flow-upload.txt
```

On GitHub open **Settings → Secrets and variables → Actions → New repository secret** and add:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | everything in `flow-upload.txt` |
| `ANDROID_KEYSTORE_PASSWORD` | the password |
| `ANDROID_KEY_ALIAS` | `flow-upload` |
| `ANDROID_KEY_PASSWORD` | the same password again |

Put `flow-upload.p12` and the password into your password manager, then delete the folder's other
files. If you lose the key, Google can replace it as long as **Play App Signing** is on (it is
part of creating a new app); it takes days.

Run the **Mobile** workflow again, on `main`.

Done when the run has an artifact **app-release.aab**. GitHub delivers it as a zip file: unzip it.
The `app-release.aab` inside is the file for Google Play.

## 6. iPhone signing: six secrets

**The certificate** (says who you are). In Git Bash, in `~/flow-keys`, with a new password:

```
read -rsp "Password: " PW; export PW
MSYS_NO_PATHCONV=1 openssl req -new -newkey rsa:2048 -nodes -subj "/CN=Flow Planner" -keyout ios.key -out ios.csr
```

1. https://developer.apple.com/account → **Certificates → + → Apple Distribution**. Upload
   `ios.csr`, download the result and save it as `distribution.cer` in the same folder.
2. Run:
   ```
   openssl x509 -inform der -in distribution.cer -out distribution.pem
   openssl pkcs12 -export -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -inkey ios.key -in distribution.pem -out distribution.p12 -passout env:PW
   base64 distribution.p12 | tr -d '\n' > distribution.txt
   ```
   The long options in the middle choose an older file format, because macOS cannot read the one
   openssl makes by default. Other guides use `-legacy` for this; on Windows that often fails with
   "unable to load provider legacy", and these options do not need it.

**The profile** (says which app).

3. Same site → **Profiles → + → App Store Connect** (under Distribution). Choose
   `com.flowplanner.app` and the certificate, download it, and save it as `flow.mobileprovision`.
4. Run `base64 < flow.mobileprovision | tr -d '\n' > profile.txt`.

**The upload key** (lets GitHub send the app to Apple).

5. App Store Connect → **Users and Access → Integrations → App Store Connect API → Team Keys →
   +**. Access: **App Manager**. Download the `.p8` file; Apple offers it only once. Note the
   **Key ID** and the **Issuer ID** on the same page.

Add these secrets on GitHub:

| Secret | Value |
| --- | --- |
| `IOS_CERT_P12_BASE64` | everything in `distribution.txt` |
| `IOS_CERT_PASSWORD` | the password of this part |
| `IOS_PROFILE_BASE64` | everything in `profile.txt` |
| `ASC_KEY_ID` | the Key ID |
| `ASC_ISSUER_ID` | the Issuer ID |
| `ASC_KEY_P8` | the whole text of the `.p8` file, opened in Notepad, with its BEGIN and END lines |

Keep `distribution.p12`, its password and the `.p8` file in your password manager and delete the
rest. The certificate and the profile expire after about a year: then make new ones and replace the
first three secrets.

Run the **Mobile** workflow on `main`. The iOS job now also sends the app to TestFlight, Apple's app for test
versions. After some minutes it appears in App Store Connect → your app → **TestFlight**. If Apple
asks about encryption, note that Flow uses only the standard encryption of https and of the phone's
own secure storage; answer Apple's questions on that basis.

Done when you have added yourself as an internal tester and installed Flow through TestFlight.

## 7. Fill in the store pages

- **Name:** Flow Planner. On the phone it is called "Flow".
- **Language and country:** English (United States). In Play Console → **Production → Countries /
  regions** add only the United States. In App Store Connect → **Pricing and Availability** choose
  only the United States. You can add countries later. The European Union has extra duties for
  sellers.
- **Price:** free, no in-app purchases, no ads.
- **Privacy policy address:** `<your SYNC_URL>/privacy`.
- **Screenshots:** make them on a phone with example plans, not your own. The iOS
  app is for iPhone only, so no iPad screenshots are needed. iPad can be added in a later version,
  but once released it cannot be taken away again.
- **Sign-in for the reviewers:** there is no account. Write that "Start a new Flow" opens the app
  with nothing else needed, and that a computer joins with the code in Settings.
- **Age:** Flow is a planner for a general audience, not for children.

## 8. Privacy answers

They follow [privacy-policy.md](privacy-policy.md). You are the one who signs them, so read the
policy first and compare the forms' own explanations.

**One thing to fix before you answer.** On both phones, Flow reads the QR code with Google's
**ML Kit**. Google says the camera picture stays on the phone, but that ML Kit sends Google some
technical data: the phone model, the app's version, an id for this installation, speed and errors.
Google also says that you must tell your users. Flow's policy does not mention this yet, and says
Flow has no analytics. Read Google's pages for
[Apple](https://developers.google.com/ml-kit/ios-data-disclosure),
[Android](https://developers.google.com/ml-kit/android-data-disclosure) and its
[terms](https://developers.google.com/ml-kit/terms), then add a section to the policy, for example:

> **Scanning a code on a phone.** Flow uses Google's ML Kit to read the QR code. The picture is
> read on your phone and is not sent anywhere. ML Kit sends Google technical data about the phone,
> the app and how the scan worked, for diagnostics and usage analytics.

**Apple, App Privacy**

| Data | Collected | Linked to the person | Used for tracking | Why |
| --- | --- | --- | --- | --- |
| Other User Content (the plans) | Yes | No: there is no account or name, only a random space ID | No | App functionality |
| What Google's page lists for ML Kit (device ID, usage, diagnostics) | Yes | as that page says | No | as that page says |

The first row is also written in the app itself (`mobile/ios/App/App/PrivacyInfo.xcprivacy`). If
you answer differently, that file has to change too.

**Google, Data safety**

| Question | Answer |
| --- | --- |
| Does the app collect or share user data? | Yes, it collects data |
| Which data? | Other user-generated content (the plans), plus what Google's page lists for ML Kit |
| Is it encrypted in transit? | Yes (https) |
| Can users ask for deletion? | Yes, by e-mail, as the policy describes |
| Is it shared with others? | The plans: no. Cloudflare only stores them for you as a service provider |
| Why? | App functionality; for ML Kit, as its page says |
| Ads? | No |

Flow asks for no name, e-mail, location or contacts. The camera is used only to scan the code. The
phone app has no AI features. If you ever add ads or analytics, change the policy and these answers
**before** that version is released.

## 9. Check it on real phones

Do this before every store release, on at least one iPhone and one Android phone, with Flow on a
computer next to them. Use test plans. Nothing here has ever been checked on a device.

**First run and sync**
- [ ] The first screen shows "Flow syncs with your computer.", "Scan code", "Enter code" and
      "Start a new Flow".
- [ ] The phone scans the code shown on the computer. The camera question appears once (iPhone).
- [ ] The other way: a second phone scans the code shown on the first phone.
- [ ] "Enter code" works with a code pasted from a message.
- [ ] Settings → Show code → Copy, then paste into another app (check this on the iPhone above all).
- [ ] A change on the computer appears on the phone, and the other way round.
- [ ] Airplane mode: change things on the phone and on the computer, then go online. Both changes
      are there on both.
- [ ] "New code" on the computer: the phone says "Not syncing". Enter the new code; nothing is lost.
- [ ] First start on an iPhone that never had Flow: "Start a new Flow" opens Today, not "Try again".
      Close the app and open it: the plans are there.
- [ ] Leave the phone's Flow in the background for a few minutes and change something on the computer.
      Back in Flow, the change shows within seconds, and Settings says "Synced" only after that.
- [ ] Settings → "Stop syncing on this device" first shows the code and a second button. A quick double
      tap does not stop syncing. After "Stop syncing", the code brings the plans back.

**Typing**
- [ ] "+" opens the sheet and the keyboard comes up by itself. The field is not hidden behind it.
- [ ] Enter on the keyboard saves the thought, on the iPhone keyboard and on the Android keyboard.
- [ ] Dictate into "+" with the keyboard's microphone and say "new line". Note what happens; no
      text may be lost.
- [ ] Type in today's note while the computer changes something. The cursor does not jump.

**Moving around**
- [ ] Tick a step, and move a task with its "⋯" menu.
- [ ] Swipe left and right between the Board's columns, also with the finger starting on
      "Add step". A swipe up or down scrolls and moves no card.
- [ ] Android back button or gesture: it closes an open sheet, menu or picker first, then leaves
      Settings, and only then the app.
- [ ] The date and time pickers open, and what you choose is saved (Schedule…, Add item).
- [ ] Settings → theme: with a dark theme on a light phone, and the reverse, the clock and battery
      at the top of the screen stay readable.
- [ ] The bottom tabs are not covered by the home bar or the navigation buttons.
- [ ] On a small phone, long titles wrap and the page does not move sideways.

**Not losing anything**
- [ ] Change something and close the app at once from the list of open apps. Open it: the change is
      there.
- [ ] Type a thought in "+" without saving it, and close the app from the list of open apps. Open it and
      tap "+": the text is there. The same for a title in "Add item".
- [ ] Leave the app in the background overnight. In the morning Today shows the new day, and what
      was in Tomorrow is in Today.
- [ ] iPhone: delete the app and install it again. It shows the first screen, not the old plans.
- [ ] Android: the same.
- [ ] Settings → Issue log: "No problems recorded.", or only lines you can explain.

**Reading aloud**
- [ ] VoiceOver (iPhone) and TalkBack (Android) read a Calendar entry with its day and times. No
      times are written on the screen itself.
- [ ] They can reach and name every button on Today, Board and Calendar.

## 10. Release

1. **Google:** Play Console → **Testing → Internal testing → Create new release** and upload
   the unzipped `app-release.aab` (part 5). On your phone, uninstall any test build first (part 2:
   wait for "Synced", have the code ready), then install Flow from the link and enter the code. Then run the closed test of part 3,
   and after that apply for production.
2. **Apple:** App Store Connect → your app → version → choose the TestFlight build → **Add for
   Review**.
3. Reviews take from hours to days. A rejection comes with a reason, and you can answer it.

**Every later version:** raise the version number (see "Making a new release" in the README; run
`node scripts/mobile-version.mjs` afterwards, which puts it into the phone projects), merge to
`main`, run the **Mobile** workflow, go through part 9, then this part. Google refuses a version
number it already has. Apple accepts more builds of the same version until that version is released.
