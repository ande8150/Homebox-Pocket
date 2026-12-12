# Installing & Running Homebox Pocket

[← Back to Homebox Pocket Overview](./README.md)

> [!IMPORTANT]
> **API Key & Usage Notice:** This app does not include a pre-configured API key. You must sign in with your own Google account and use your own **Gemini API key and token quota** to run it.

---

## 1. Import & Run in Google AI Studio

1. Copy the URL of this GitHub repository.
2. Go to [Google AI Studio](https://aistudio.google.com/) and sign in with your own Google account.
3. Navigate to the **Build** page.
4. Click the **`+`** icon in the bottom-left of the prompt box and select **Import from GitHub**.
5. Paste the repository URL and import the project.
6. Run the app—AI Studio will automatically connect it to your own account and API quota.

---

## 2. Publish Your App

Publishing deploys your imported copy to a live HTTPS URL (hosted on Google Cloud Run) so you can open and install it on your phone or computer anytime without keeping AI Studio open.

1. After importing and verifying the app in Google AI Studio, click **Publish** (or **Deploy**) in the top-right corner of the toolbar.
2. Choose your deployment option:
   - **Google Cloud Starter Tier** *(if eligible on a personal Google account)*: deploys without setting up a separate billing account.
   - **Google Cloud Project**: select or link a Google Cloud project with Cloud Billing enabled.
3. Click **Continue** / **Publish your app** and wait a minute or two while AI Studio builds and deploys the app to Cloud Run.
4. Once deployment finishes, copy your live **App URL** (ending in `.run.app`). Your Gemini API key remains managed securely on the server side.

---

## 3. Install the Web App on Your Device

Homebox Pocket is an installable Progressive Web App (PWA). Open your published `.run.app` URL on each device you want to use it on:

### Android (Chrome or Edge)
1. Open your published `.run.app` URL in **Chrome** (recommended—supports Web Bluetooth for Niimbot label printing).
2. Install using either method:
   - **From inside the app:** Open **Settings**, scroll to **Install Mobile App**, and tap **Install App**.
   - **From the browser menu:** Tap the browser menu (**`⋮`**) in the top-right corner and select **Install app** (or **Add to Home screen**).
3. Confirm **Install** to add Homebox Pocket to your home screen and app drawer.

### iPhone / iPad (Safari)
1. Open your published `.run.app` URL in **Safari**.
2. Tap the **Share** button in Safari's toolbar.
3. Scroll down and tap **Add to Home Screen**.
4. Tap **Add** to launch Homebox Pocket in full-screen standalone mode.

> [!NOTE]
> Safari on iOS/iPadOS does not support Web Bluetooth, so direct Bluetooth Niimbot label printing requires Chrome/Edge on Android or desktop.

### Desktop (Chrome or Edge)
1. Open your published `.run.app` URL in **Chrome** or **Edge**.
2. Click the **Install** icon on the right side of the address bar—or open **Settings → Install Mobile App → Install App** inside Homebox Pocket.
3. Click **Install** to run Homebox Pocket in its own standalone app window.

### Connect to Your Homebox Server
Once installed, open **Homebox Pocket**, go to the **Settings** tab, enter your self-hosted **Homebox Server URL** along with your email/username and password, and sign in.

---

## 4. Pulling & Publishing Future Updates

When updates are pushed to this repository:

1. Open your imported copy in Google AI Studio.
2. Click **Settings (`⚙️`)** in the top toolbar and open the **GitHub** tab.
3. When you see **Remote Changes Ready**, click **Pull Changes** to update your copy.
4. Click **Publish** / **Redeploy** in the top-right toolbar to push the update to your live `.run.app` URL. Your installed devices will pick up the update automatically the next time you open the app.
