# Standalone Android & Google Play Store Migration Plan (Zero-Hosting Capacitor Architecture)

A complete, step-by-step blueprint for packaging **Homebox Pocket** as a 100% self-contained Android app for the Google Play Store with **zero hosted backend servers**. Once exported and built externally with Capacitor, every request—Homebox HTTPS inventory sync, Niimbot B1 Bluetooth LE printing, and optional user-supplied Gemini AI—runs directly from the user's Android device.

---

## Confirmed Decisions

- **Zero-Hosting Native Packaging**: Package the compiled React application inside a standalone Android App Bundle (`.aab`) using **Capacitor** rather than a hosted Trusted Web Activity (TWA), eliminating any need to deploy or maintain a cloud server.
- **Optional User-Supplied Gemini API Key (BYOK)**: AI features (Photo ID, Bulk Photo ID, Voice & Text Assistant, Voice Previews) run directly from the device using an optional Gemini API key entered by the user in Settings and stored in encrypted Android storage. Core inventory browsing, search, item editing, QR scanning, and Niimbot printing work fully with no API key configured.
- **Native Capacitor Bluetooth LE Adapter**: Because Android WebView does not support Web Bluetooth (`navigator.bluetooth`), Niimbot B1 printing is preserved by writing a thin Capacitor BLE transport adapter that plugs directly into the existing Niimbot protocol, print-task state machine, and thermal label renderer.
- **Public HTTPS Homebox Servers Only**: Restrict Homebox connections to `https://` endpoints. This eliminates Android cleartext HTTP security exceptions (`usesCleartextTraffic`) and simplifies Play Store security reviews while bypassing browser CORS via Capacitor's native HTTP stack.

---

## 1. Overview & Core Concept

- **What Changes Architecturally**: Today, the web app uses an Express server (`server.ts`) to proxy Homebox API calls (avoiding browser CORS), hold a server-side Gemini API key, and bridge the Gemini Live WebSocket. In the standalone Android build, that Express layer is retired completely—Capacitor's native Android runtime provides CORS-free HTTPS networking, encrypted on-device key storage, native Bluetooth LE access, and native permission dialogs.
- **Target Audience**: Self-hosted Homebox users who want to install Homebox Pocket straight from Google Play, connect it to their own HTTPS Homebox instance, print Niimbot B1 labels over Bluetooth, and optionally plug in their own Google AI Studio API key for AI workflows.
- **Key Value**: Zero ongoing server bills, zero server maintenance, direct device-to-Homebox privacy, and full Play Store distribution.

---

## 2. User Experience & Android Feature Parity

### What Works Identically Out of the Box
- **Core Inventory, Locations, Totes & Tags**: Full browsing, multi-select bulk move (items + sub-locations), search history, recently viewed sorting, item detail view, and Entity Types management.
- **Offline Queue, Draft Recovery & Settings Backup**: IndexedDB offline mutation queue, Add Item / Bulk Create crash recovery, and JSON settings export/import (excluding raw API keys from backups by default for safety).
- **Thermal Label Engine**: 203/300 dpi WYSIWYG label preview, 50 × 30 mm default + custom mm sizing, switchable layouts, QR URL encoding, copy count stepper, and auto-closing print modal.

### Android-Specific UX Enhancements Required
1. **Optional AI Onboarding & Graceful Locking**:
   - In **AI & Voice Settings**, add a **Gemini API Key** section (masked input, "Test Key" validation, "Clear Key", and a link explaining how to obtain a free or paid key from Google AI Studio).
   - When no key is configured, hide or show a clean inline prompt ("Add a Gemini API key in AI & Voice Settings to enable photo identification and AI assistant") on AI actions instead of throwing network errors.
2. **Android Hardware Back Button**:
   - Wire Capacitor's native Android back-button listener into the existing in-app navigation stack so pressing or swiping back closes modals/overlays step-by-step and minimizes the app only from the root Inventory view.
3. **Runtime Permission Prompts**:
   - Request **Camera** (QR scan + photo capture), **Microphone** (Voice Assistant), and **Nearby Devices / Bluetooth** (Niimbot B1 pairing on Android 12+) right before the user invokes each feature—never all at once on first launch.
4. **Native BLE Device Picker**:
   - Replace Chrome's built-in Web Bluetooth chooser with a clean in-app Bluetooth scan sheet inside Printer & Label Settings and the Print Label pop-up listing nearby Niimbot printers with signal strength and one-tap connect.

### Feature Compatibility Matrix (Web PWA vs. Standalone Android)

| Feature | Standalone Android Status | Migration Effort |
| :--- | :--- | :--- |
| Homebox CRUD, Search, Bulk Move, Entity Types | Fully supported (HTTPS) | Medium — swap proxy calls to Capacitor Native HTTP |
| Image Uploads & Resizing | Fully supported | Low — send multipart/binary via native HTTP or CORS-enabled HTTPS |
| Camera Photo Capture & QR/Barcode Scanner | Fully supported | Low — add Android camera permissions + WebView media grant |
| Niimbot B1 Bluetooth LE Printing | Fully supported via native BLE | Medium — ~100-line Capacitor BLE transport subclass |
| Offline Queue, Drafts & JSON Settings Backup | Fully supported | Low — use Capacitor Share/Filesystem for clean Android JSON export |
| Gemini Photo ID, Bulk ID & Text Assistant | Supported (BYOK) | Medium — port server prompt/tool logic to client module |
| Gemini Live Real-Time Voice | Supported (BYOK) | Medium — direct client Live session + WebView mic permission |
| Browser Speech Fallback (`SpeechRecognition`) | Unreliable in Android WebView | Medium — swap to Capacitor native Speech Recognition & TTS plugins |
| Local LAN HTTP Homebox (`192.168.x.x`) | Intentionally omitted (HTTPS only) | None — enforce `https://` validation |

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Capacitor Native HTTP vs. Direct `fetch()` for Homebox**
  - *Chosen Approach*: Route Homebox requests through Capacitor's built-in native HTTP bridge (`CapacitorHttp`) when running on Android.
  - *Why*: Most self-hosted Homebox servers do **not** configure permissive CORS headers for `capacitor://localhost` or `https://localhost`. Native HTTP bypasses Android WebView CORS entirely so users never need to reconfigure their Homebox reverse proxy.
  - *Alternatives Considered*: Asking users to edit Nginx/Caddy/Traefik CORS headers on their Homebox server—rejected because it creates high setup friction and breaks out-of-the-box onboarding.

- **Decision 2 — Subclassing `@mmote/niimbluelib`'s Abstract Client vs. Rewriting Printing**
  - *Chosen Approach*: Implement a `NiimbotCapacitorBleClient` subclass of `NiimbotAbstractClient` backed by `@capacitor-community/bluetooth-le`.
  - *Why*: `@mmote/niimbluelib` cleanly isolates transport behind just 5 methods (`connect`, `disconnect`, `isConnected`, `sendRaw`, `getType`) plus feeding incoming GATT notification bytes into `processRawPacket()`. Subclassing keeps 100% of the existing print-task orchestration, 203/300 dpi renderer, battery/lid telemetry, and `PrintError` messages intact.
  - *Alternatives Considered*: Rewriting the Niimbot binary protocol in Kotlin—rejected as redundant and high maintenance.

- **Decision 3 — Encrypted On-Device Storage for User Gemini API Keys & Homebox Tokens**
  - *Chosen Approach*: Store the optional Gemini API key (and optionally the Homebox bearer token) in Android Keystore via a Capacitor secure-storage plugin, keeping non-sensitive settings in local storage and excluding the Gemini API key from JSON settings exports by default.
  - *Why*: Protects sensitive user credentials at rest on Android and aligns with Google Play Data Safety best practices.
  - *Alternatives Considered*: Storing the Gemini API key in plain `localStorage`—simpler, but weaker protection on rooted devices or shared backup files.

- **Decision 4 — Public Model Compatibility for User API Keys**
  - *Chosen Approach*: Verify and map default model selections in the standalone build to standard publicly available Gemini API model IDs compatible with user-created Google AI Studio API keys (both free and billing-enabled tiers), while keeping the Custom Model ID option for newer releases.
  - *Why*: Preview/internal model aliases can differ from standard public API quotas; clear 403/404/429 error guidance helps users pick a model supported by their key tier.

> **Security & Play Store Note on Client-Side API Keys**: Never embed your own personal Gemini API key into a distributed `.aab`. Because this architecture uses **user-supplied keys only**, each user's key stays strictly on their own device and talks directly to `generativelanguage.googleapis.com` over HTTPS—no third-party server ever sees it.

---

## 4. Technical Architecture & Migration Roadmap

### Target Standalone Android Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│                   Android App (.aab via Capacitor)                   │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │               React + Vite UI (Android WebView)                │  │
│  │  Inventory · Locations · Tags · Settings · Label Preview UI    │  │
│  └───────┬──────────────────────────┬───────────────────────┬─────┘  │
│          │                          │                       │        │
│          ▼                          ▼                       ▼        │
│  ┌───────────────────┐    ┌─────────────────────┐   ┌──────────────┐ │
│  │ Homebox Client    │    │ On-Device AI Engine │   │ Niimbot BLE  │ │
│  │ (CapacitorHttp)   │    │ (@google/genai)     │   │ Transport    │ │
│  │ - Bypasses CORS   │    │ - Uses BYOK from    │   │ Adapter      │ │
│  │ - HTTPS-only URLs │    │   Android Keystore  │   │ (Cap BLE)    │ │
│  │ - Multipart photo │    │ - Photo/Bulk ID     │   │ - Subclasses │ │
│  │   uploads         │    │ - Tool-calling chat │   │   Abstract   │ │
│  │                   │    │ - Direct Live API   │   │   Client     │ │
│  └─────────┬─────────┘    └──────────┬──────────┘   └──────┬───────┘ │
└────────────┼─────────────────────────┼─────────────────────┼─────────┘
             │ HTTPS                   │ HTTPS / WSS         │ BLE GATT
             ▼                         ▼                     ▼
  ┌─────────────────────┐   ┌───────────────────────┐  ┌──────────────┐
  │ User's Public HTTPS │   │ Google Gemini API     │  │ Niimbot B1   │
  │ Homebox Server      │   │ (User's own key/bill) │  │ Label Maker  │
  └─────────────────────┘   └───────────────────────┘  └──────────────┘
```

### Step-by-Step Migration Phases (After Exporting Repository)

#### Phase 1 — Export & Capacitor Android Scaffolding
1. Export the repository locally (Node 20+, JDK 17+, Android Studio with Android SDK 35+ installed).
2. Remove the Express server dependency from the mobile build pipeline (keep `vite build` producing static `dist/`).
3. Install Capacitor core, CLI, and Android platform (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`) plus native plugins:
   - `@capacitor/app` (hardware back button & lifecycle)
   - `@capacitor-community/bluetooth-le` (Niimbot B1 GATT transport)
   - `@capacitor/filesystem` & `@capacitor/share` (reliable JSON settings export/import on Android)
   - `@capacitor-community/speech-recognition` & `@capacitor-community/text-to-speech` (for Browser Speech fallback mode)
   - Encrypted Keystore plugin (e.g., `capacitor-secure-storage-plugin` or `@capawesome/capacitor-secure-preferences`) for the optional Gemini API key.
4. Initialize Capacitor (`appId: "ca.theandersons.homeboxpocket"` or your chosen reverse-domain package ID, `appName: "Homebox Pocket"`, `webDir: "dist"`), enable `CapacitorHttp` in Capacitor config, and run `npx cap add android`.

#### Phase 2 — Replace Express Homebox Proxy with Direct Native HTTPS Client
1. Refactor the Homebox API client layer so every endpoint currently calling `/api/homebox/...` calls `<serverUrl>/api/v1/...` directly with `Authorization: Bearer <token>`.
2. Enforce strict `https://` validation on the Homebox Server URL (matching your public HTTPS-only choice).
3. Handle binary image fetches (item thumbnails/attachments) via native HTTP returning base64/blob URLs, and handle photo uploads (`POST /api/v1/items/{id}/attachments`) using native multipart upload so resized photos upload cleanly without CORS issues.
4. Retire server-side SSRF checks (no longer needed once requests originate directly from the user's phone).

#### Phase 3 — Native Bluetooth LE Adapter for Niimbot B1
1. Create a Capacitor BLE transport class extending `@mmote/niimbluelib`'s `NiimbotAbstractClient`:
   - `connect()`: Initialize `@capacitor-community/bluetooth-le`, scan/request devices matching Niimbot service UUID `e7810a71-73ae-499d-8c15-faa9aef0c3f2` (or Niimbot name prefixes like `B1`, `B21`, `D110`), connect GATT, discover the characteristic supporting `notify` + `writeWithoutResponse`, register disconnect callback, start notifications forwarding every `DataView` to `this.processRawPacket(value)`, and call `this.negotiateAndGetPrinterInfo()`.
   - `sendRaw(data)`: Write bytes via `BleClient.writeWithoutResponse(...)` respecting BLE MTU chunking and packet interval.
   - `disconnect()` / `isConnected()` / `getType()`: Mirror clean teardown and emit `disconnect` events so the Print Label modal and Settings status stay synchronized.
2. Select the transport automatically at runtime: use the Capacitor BLE adapter on Android native and keep `NiimbotBluetoothClient` when running in a desktop/mobile browser.
3. Add Android 12+ Bluetooth permissions to `AndroidManifest.xml`:
   - `BLUETOOTH_SCAN` (with `android:usesPermissionFlags="neverForLocation"` so you do **not** need to ask users for GPS location permission!)
   - `BLUETOOTH_CONNECT`
   - Legacy `BLUETOOTH` / `BLUETOOTH_ADMIN` / `ACCESS_FINE_LOCATION` scoped strictly to `android:maxSdkVersion="30"` for older Android devices.

#### Phase 4 — Port Gemini AI Features On-Device (Optional BYOK)
1. **Key Management UI**: Add an optional **Gemini API Key** card inside **AI & Voice Settings** (stored in Android Keystore, never auto-exported in plain JSON backups) with a quick "Test Key" button and clear empty-state guidance when no key is set.
2. **Client-Side AI Service**: Move the prompt builders, JSON response schemas, and inventory function-calling loop (item search, create, move, multi-item move confirmation cards) out of the Express server into a client-side TypeScript module invoking `@google/genai` with the user's key:
   - Single & Bulk Photo Identification (`generateContent` with `responseSchema`).
   - Text & Tool-Calling Assistant (executing Homebox tool lookups directly through the on-device Homebox client and returning confirmation cards for mutations).
   - Gemini Voice Previews (`apiVersion: "v1beta"` TTS).
   - Gemini Live Real-Time Audio (`apiVersion: "v1beta"` `live.connect` directly from the device, streaming 16 kHz mic PCM and playing 24 kHz audio output, handling tool calls locally).
3. **Browser Speech Fallback**: Swap Web Speech API calls on Android to the Capacitor Speech Recognition and Text-to-Speech plugins so the non-Live fallback mode works reliably inside Android WebView.

#### Phase 5 — Android Permissions, WebView Media & Lifecycle Polish
1. **Android Manifest & WebView ChromeClient**:
   - Declare `INTERNET`, `CAMERA`, `RECORD_AUDIO`, and Bluetooth permissions.
   - Ensure Capacitor's Android WebView grants `PermissionRequest` (`RESOURCE_VIDEO_CAPTURE`, `RESOURCE_AUDIO_CAPTURE`) after runtime permissions are approved so `html5-qrcode`, camera capture, and Live Voice mic access work seamlessly.
2. **Back Navigation & Safe Areas**:
   - Hook `@capacitor/app` `backButton` events into the existing back-handler stack.
   - Verify status bar and navigation bar inset styling (`@capacitor/status-bar`) against the dark `#0B0D10` header and bottom dock.
3. **File Export/Import**:
   - Use Capacitor Filesystem + Share on Android for **Export Settings** so the JSON backup opens Android's native Save/Share sheet cleanly.

#### Phase 6 — Signing, Testing & Google Play Store Submission
1. **App Signing & Versioning**:
   - Configure a release keystore in Android Studio (`Build → Generate Signed App Bundle / APK → Android App Bundle (.aab)`), enable Google Play App Signing, and keep `versionCode` (monotonically increasing integer) and `versionName` (`1.16.1`, etc.) updated on each release.
2. **Google Play Console Setup ($25 one-time fee)**:
   - Create store listing: app icon (512 × 512), feature graphic (1024 × 500), phone screenshots, and a public **Privacy Policy URL** explaining that Homebox credentials, inventory data, and optional Gemini API keys remain on-device and connect directly to the user's chosen Homebox server and Google's Gemini API.
   - Complete the **Data Safety** form (declare user-initiated transmission to user-configured server + optional Google AI API; no developer data collection).
   - Complete **App Access** instructions for Google Play reviewers: note that Homebox login requires a self-hosted server and provide demo/reviewer credentials (or a temporary test Homebox account) so reviewers can test past the login screen. Note clearly that the Gemini API key is optional.
   - Declare why **Bluetooth**, **Camera**, and **Microphone** permissions are used (thermal label printing, QR/photo capture, voice assistant).
3. **Closed Testing & Production Rollout**:
   - Personal Google Play developer accounts created after Nov 2023 must run a **Closed Testing** track with at least **12 testers opted in for 14 consecutive days** before applying for Production release.
   - Test thoroughly on a physical Android phone with your Niimbot B1 (fresh install, BLE permission prompt, multi-copy printing, camera QR scan, photo upload, offline queue, and BYOK AI flows) before submitting to Production.

---

### Verification Checklist (When Executing Externally)
- [ ] Cold launch without a Gemini API key: sign in to HTTPS Homebox, browse Inventory/Locations/Tags, scan a QR label, and print to Niimbot B1 with zero errors.
- [ ] Add a Gemini API key in AI & Voice Settings: verify single photo ID, bulk photo ID, text assistant multi-item move, voice preview, and Gemini Live voice session.
- [ ] Airplane mode test: verify cached browsing and offline queue replay upon reconnection.
- [ ] Backup & Restore test: export JSON via Android share/save, reset app data, import backup, and confirm all settings restore (without leaking the API key).
- [ ] Release `.aab` passes Google Play Console pre-launch report with zero crashes or missing permission declarations.
