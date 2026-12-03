# CRM Workspace for Android and iOS

## Run on a phone

1. Start the CRM backend from the repository root with `./start.ps1`.
2. In this directory, run `npm ci` and copy `.env.example` to `.env`.
3. Set `EXPO_PUBLIC_API_URL` to the API address reachable by your phone. For a local physical device, use the computer’s LAN IP and port 3000 on the same network. The Android emulator can use `http://10.0.2.2:3000`. Set `EXPO_PUBLIC_WEB_URL` to the web frontend address for booking links and browser handoffs.
4. Run `npm start` and scan the new QR code with Expo Go for SDK 58. If Metro was running before the SDK upgrade, stop it and run `npm start -- --clear`. For a local emulator or simulator, use `npm run android` or `npm run ios`. Running the iOS simulator requires macOS. Use **Explore demo workspace** to try the screens without a server.

Live sign-in uses the existing CRM email, password, and authenticator policy. Company sign-in and administrative setup are available from the web workspace. Changes made in the mobile demo reset when you exit it.

## Build with EAS

From this directory, sign in and link the app to your Expo account once.

```sh
npx eas-cli login
npx eas-cli init
```

Use your organization’s Android package and iOS bundle identifiers in `app.json` before the first store build. Set `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_WEB_URL` in your EAS project’s **preview** and **production** environments. Packaged builds require a reachable HTTPS API. These Expo variables are public addresses embedded in the app.

| Result | Command |
| --- | --- |
| Installable Android APK | `npx eas-cli build --platform android --profile preview` |
| Internal iOS build | `npx eas-cli build --platform ios --profile preview` |
| Android Play Store bundle | `npx eas-cli build --platform android --profile production` |
| iOS App Store or TestFlight build | `npx eas-cli build --platform ios --profile production` |

Internal iOS builds require Apple signing and registered test devices. EAS can build iOS remotely from Windows. [EAS Android APKs](https://docs.expo.dev/build-reference/apk/) · [EAS internal distribution](https://docs.expo.dev/build/internal-distribution/) · [EAS environment variables](https://docs.expo.dev/eas/environment-variables/)

## Workspace features

- Ask drafts use the workspace language model and an active AI agent. Voice input uses the configured speech provider. The app asks before sending prompts or recordings.
- Calling uses the phone dialer or the CRM voice queue. Queueing uses the workspace provider and requires recorded phone consent.
- Attendance supports the branch check-in policy, including a current location or a camera photo when required. Staff can request leave, log hours, and submit their week. Leave shows approved days by type from existing CRM records.
- The app shares the web brand and color palette. Glass surfaces use native blur on iOS and Android 12 or newer and translucent gradients on older Android versions.

Run `npm run typecheck` for TypeScript validation and `npx expo export --platform all` to verify the native bundles.
