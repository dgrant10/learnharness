# LearnHarness for iPhone

LearnHarness for iPhone is a SwiftUI companion for iOS 18 or later. It connects to the LearnHarness web server on your Mac through private HTTPS Tailscale Serve.

## Set up the Mac and iPhone

1. Install and sign in to Tailscale on both devices. Set up the Mac server using the [private Tailscale access instructions](../docs/development.md#private-access-over-tailscale). Use a server revision with both Study Goals exam readiness and [Tailscale access](https://github.com/dgrant10/learnharness/pull/8).
2. On the Mac, set up ACT 301 in Study Goals and configure the model connections used by study chat and rehearsal.
3. Open [LearnHarness.xcodeproj](LearnHarness/LearnHarness.xcodeproj) in Xcode. Add your Apple account in **Xcode → Settings → Accounts**.
4. Select the **LearnHarness** app target. In **Signing & Capabilities**, enable **Automatically manage signing** and select your **Personal Team** or paid developer team. If signing reports that the bundle identifier is unavailable, change it to a unique identifier for your team.
5. Connect and unlock your iPhone, trust the Mac when prompted, and enable **Developer Mode** under **Settings → Privacy & Security** if prompted. Select the iPhone as the run destination and press **Run** in Xcode.
6. In LearnHarness on the iPhone, open **Settings**, enter the HTTPS address printed by Tailscale Serve, and save. Keep the Mac awake and connected to Tailscale while using the app.

A free Personal Team provisioning profile expires after seven days. Run the app from Xcode again to renew it. A paid Apple Developer Program team can use development signing for a registered iPhone. [Apple Developer account overview](https://developer.apple.com/help/account/basics/about-your-developer-account/)

## Run the fixture tests

Use an installed iOS simulator. Substitute its device name in the destination argument.

```sh
xcodebuild -project ios/LearnHarness/LearnHarness.xcodeproj \
  -scheme LearnHarness \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -parallel-testing-enabled NO test
```

The tests use bundled JSON and SSE fixtures with an intercepted URL session. Every fixture request is checked against the same route list the server uses for remote access.
