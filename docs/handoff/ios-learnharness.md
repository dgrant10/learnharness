# LearnHarness iPhone app handoff

The SwiftUI app provides Today, study chat with streaming and block navigation, exam rehearsal, and the ACT 301 skill path. It targets iOS 18 or later and uses the existing Study Goals and chat routes. Today derives the time zone from the phone. Settings store the Mac's HTTPS Tailscale address in app preferences. ACT 301 rehearsal defaults to multiple choice and offers worked problems when the goal supports them.

[Install and test the app](../../ios/README.md). The server requires the [Tailscale access PR](https://github.com/dgrant10/learnharness/pull/8) and the Study Goals exam-ready routes already on fork main.

Xcode built the app and passed all four JSON and SSE fixture tests on one iPhone 17 simulator running iOS 26.4. Live iPhone signing and the end-to-end tailnet connection need an owner device and a Mac running Tailscale Serve.
