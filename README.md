# Homebox Pocket

A mobile-first, voice-controlled Progressive Web App (PWA) client for self-hosted [Homebox](https://homebox.software/) inventory management. It works with modern Homebox (`v0.26+` unified Entities) as well as legacy Homebox (`v0.25` and earlier).

Sharing a copy in case it helps anyone.  I'm not committing to updates or customizations, but am building what works for me.  It may help you too.

> **Getting Started:** See **[INSTALL.md](./INSTALL.md)** for setup, API key notice, and how to run or update Homebox Pocket in Google AI Studio.

## Screenshots

<table>
  <tr>
    <td align="center">
      <img src="./public/assets/aistudio/Screenshot_20261212_145855_Chrome_7df28f08.jpg" alt="Inventory list view" width="180" /><br />
      <sub><b>Inventory</b></sub>
    </td>
    <td align="center">
      <img src="./public/assets/aistudio/Screenshot_20261212_145908_Chrome_bdb73486.jpg" alt="Filter and Sort Inventory" width="180" /><br />
      <sub><b>Filter &amp; Sort</b></sub>
    </td>
    <td align="center">
      <img src="./public/assets/aistudio/Screenshot_20261212_145928_Chrome_0e2fd886.jpg" alt="Add Inventory Item" width="180" /><br />
      <sub><b>Add Item</b></sub>
    </td>
    <td align="center">
      <img src="./public/assets/aistudio/Screenshot_20261212_150005_Chrome_8f26ea5e.jpg" alt="Nested Tags view" width="180" /><br />
      <sub><b>Tags</b></sub>
    </td>
    <td align="center">
      <img src="./public/assets/aistudio/Screenshot_20261212_150020_Chrome_31bfeb26.jpg" alt="Gemini Live Voice and Camera Assistant" width="180" /><br />
      <sub><b>Voice &amp; Camera AI</b></sub>
    </td>
  </tr>
</table>

## Features

- [Inventory Browsing, Search & Filtering](#inventory-browsing-search--filtering)
- [Locations, Totes & Hierarchy Management](#locations-totes--hierarchy-management)
- [Items: Viewing, Creating & Editing](#items-viewing-creating--editing)
- [Bulk Create with AI Photo Analysis](#bulk-create-with-ai-photo-analysis)
- [AI Voice, Text & Visual Assistant (Gemini)](#ai-voice-text--visual-assistant-gemini)
- [QR Code Scanning](#qr-code-scanning)
- [Bluetooth Thermal Label Printing (Niimbot)](#bluetooth-thermal-label-printing-niimbot)
- [Tags & Custom Entity Types](#tags--custom-entity-types)
- [Offline Support & Mobile PWA Experience](#offline-support--mobile-pwa-experience)
- [Settings, Backup & Restore](#settings-backup--restore)

---

## Inventory Browsing, Search & Filtering

- **List & Grid Views**: Switch between a compact List view and a visual Grid view; your preference is remembered automatically.
- **Fast Partial-Word Search**: Search items and locations using partial words or names.
- **Recent Searches**: Tapping the search bar displays your 5 most recent searches so you can re-run, remove, or clear them with a tap. Pressing the mobile keyboard's Search button dismisses the keyboard immediately so results are unobstructed.
- **Rich Filters**: Narrow down your inventory by:
  - **Location** (automatically includes items stored in nested sub-locations and totes)
  - **Tag**
  - **Photos** (*All*, *Has Images*, or *Missing Images*)
  - **Asset ID** (*All*, *Has Asset ID*, or *Missing Asset ID*)
- **Flexible Sorting**: Sort your inventory by **Alphabetical (A–Z)**, **Creation Date**, **Modified Date**, or **Recently Viewed**, in either ascending or descending order. The active sort order stays visible and tappable to open the Filter & Sort menu.
- **Full Location Paths on Cards**: Every item card displays its complete location hierarchy (for example, `Garage › Tool Shelf › Tote 4`) so you always know exactly where an item lives.
- **Multi-Select Bulk Actions**: Tap **Select** or long-press any item or location card to select multiple entries at once and:
  - **Move** items and/or locations/totes to a new location
  - **Add Tags** in bulk
  - **Remove Tags** in bulk

---

## Locations, Totes & Hierarchy Management

- **Interactive Location Tree**: Browse all rooms, shelves, totes, and custom location types in a collapsible nested tree with **Expand All**, **Collapse All**, and instant tree search.
- **Sticky Full Breadcrumbs**: When viewing a location, the full clickable ancestor path stays pinned to the top of the screen while you scroll, with the active location highlighted prominently so long names are never cut off.
- **Sub-Locations & Nested Contents**: Each location page displays its direct **Sub-Locations / Totes** at the top alongside items stored directly in the location and inside its nested containers.
- **Full Location Editing**: Tap the **Edit** (pencil) icon on any location page to edit:
  - **Name**
  - **Entity ID** (with an inline QR scanner button)
  - **Entity Type** (reclassify between Location, Tote, Item, or any custom Homebox type)
  - **Parent Location** (shows full hierarchy paths and automatically prevents circular nesting)
  - **Tags** (select existing tags or create new ones inline)
  - **Description & Notes**
  - **Photo & File Attachments** (take photos, upload photos/files, choose the featured image, or delete attachments)
  - **Delete Location** (with confirmation)
- **Quick Move & Bulk Move**: Use the **Move** button on any location page to reparent it—or move it to **Top Level (No Parent)**—or multi-select sub-locations, totes, and items together to move them all in one step.
- **Location-Scoped Creation**: Launch **Add Item** or **Bulk Create** directly from a location page with that location pre-selected.

---

## Items: Viewing, Creating & Editing

- **Complete Item Details**: View and edit **Name**, **Entity Type**, **Location** (with one-tap jump to the location page), **Quantity**, **Asset ID** (with inline QR scanning), **Manufacturer**, **Model Number**, **Serial Number**, **Tags**, **Description**, and **Notes**.
- **Entity Type Support**: Create or edit any Homebox entity type—including **Item**, **Location**, **Tote**, **Shelf**, or custom server types. Item-only fields (Quantity, Manufacturer, Model Number, Serial Number) are automatically hidden when working with location types.
- **Photo & File Attachments**:
  - **Take Photo** directly with your device camera, **Upload Photo** from your photo library, or **Upload File** for PDFs, manuals, receipts, and other documents.
  - **Featured Picture**: Choose any photo attachment as the item's primary thumbnail from either the detail page or the full-screen viewer.
  - **Delete Attachments**: Remove individual photos or files directly from the detail page or full-screen viewer.
  - **Full-Screen Pinch-to-Zoom Lightbox**: Inspect item photos up close with pinch-to-zoom, swipe navigation across multiple photos, file size display, and one-tap download.
- **Automatic Image Resizing**: Choose how photos are resized before uploading in Settings—**Small** (max 640px), **Medium** (max 1280px, default), **Large** (max 1920px), or **Original** (no resize)—to balance quality and upload speed.
- **AI Photo Auto-Fill (Single Item)**: Snap or upload a photo on the Add Item screen and let Gemini automatically populate the **Name**, **Description**, **Manufacturer**, **Model Number**, **Serial Number**, and **recommended Tags**.
- **Draft Auto-Save**: In-progress item drafts are preserved locally so you don't lose work if you switch apps.

---

## Bulk Create with AI Photo Analysis

Launch **Bulk Create** from any location page to rapidly catalog an entire shelf, drawer, or tote:

- **Multi-Photo Capture & Upload**: Take a series of photos or select multiple images from your device in one session.
- **Multi-Item Detection & Auto-Crop**: Optionally enable multi-item mode to photograph several items in a single shot—Gemini detects each individual object and automatically crops a dedicated photo for every item.
- **Streaming Review Queue**: Review, edit, and save items as soon as Gemini finishes analyzing each photo—no need to wait for the entire batch to finish.
- **Batch Defaults & Per-Item Overrides**: Set a default **Entity Type** and batch **Tags** for the session, while overriding any individual item's Entity Type, fields, tags, or scanning a pre-printed QR **Asset ID**.
- **Automatic Session Recovery**: Active Bulk Create sessions are saved locally and automatically resume if the browser reloads or is interrupted.

---

## AI Voice, Text & Visual Assistant (Gemini)

Tap the microphone button anywhere in the app to open the Gemini-powered Inventory Assistant:

- **Gemini Live Two-Way Voice Chat**: Hold natural, real-time spoken conversations about your inventory, with 8 selectable Gemini Live voices (*Kore*, *Puck*, *Zephyr*, *Charon*, *Fenrir*, *Aoede*, *Leda*, *Orus*), built-in voice previews, and a **Browser Speech** fallback mode.
- **Silent Text Chat**: Prefer typing? Type any question or command—typed prompts respond silently in text, and tapping the text box immediately stops an active voice session and closes the microphone.
- **Search & Organize with Natural Language**:
  - Ask where items are stored (answers include the full parent location path).
  - Ask what is inside any room, shelf, or tote.
  - Add new items, update quantities/descriptions/notes, move items, move totes/locations (including to Top Level), or delete items.
- **Review Before Saving (Single & Batch Confirmation Cards)**: Every change proposed by Gemini appears on an interactive confirmation card before touching Homebox. Multi-item and multi-location requests are grouped into a single batch card with **Confirm All** (with live progress), **Cancel All**, and per-item remove buttons.
- **Photo Lookup in Chat**: Use **Take Photo** or **Upload Photo** inside the assistant chat bar to check whether an object is already in your Homebox inventory. Gemini searches your catalog, visually compares your photo side-by-side against top candidate items' stored Homebox photos, and automatically decodes any visible Homebox QR code labels.
- **Live Camera Viewfinder in Voice Chat**: Toggle the **Camera** button during a Gemini Live voice session (off by default) to point your phone at items or shelves in real time—complete with rear/front camera flip, live Homebox QR code recognition, and a **Snap & Compare** button for deep photo-to-photo matching.
- **One-Tap "Add Item with Photo" Handoff**: If a photographed item isn't in Homebox yet, tap one button to open **Add Item** with your photo and Gemini's suggested name and description already filled in.
- **Custom AI Instructions & Model Choice**: Configure custom instructions separately for **AI Item Creation** and the **AI Assistant**, and choose from preset Gemini models or enter a custom model ID in **AI & Voice Settings**.

---

## QR Code Scanning

- **Instant Item & Location Lookup**: Tap the QR scanner icon in Inventory to scan any Homebox item or location QR label and jump straight to it.
- **Inline Asset ID / Entity ID Assignment**: Tap the QR icon inside the Asset ID or Entity ID input on **Add Item**, **Bulk Create**, **Item Details**, or **Location Edit** to scan a pre-printed Homebox label directly into the field (with automatic dash normalization, e.g., `000--296` → `000-296`).
- **Camera Controls**: Opens at **2x hardware zoom** by default for easier scanning of small labels, with **1x / 2x / 3x** presets, fine **− / +** zoom buttons, a multi-camera **lens switcher**, and a **flashlight** toggle on supported devices.

---

## Bluetooth Thermal Label Printing (Niimbot)

Print custom QR and text labels straight from the browser over Bluetooth LE (Web Bluetooth):

- **Supported Printers**: Built for **Niimbot B1** (203 dpi, default), plus **Niimbot B1 Pro** (300 dpi), **B21**, **B3S**, **D110**, and **Auto-Detect on Connect**.
- **One-Tap Printing Anywhere**: Every **Item Detail** page and **Location** page includes a **Print Label** icon that opens a quick print pop-up with a live monochrome preview, copy-count stepper, per-print custom text override, live Bluetooth/print progress updates, automatic close on success, and clear diagnostics if printing fails.
- **Printer & Label Settings**:
  - **Live Monochrome Thermal Preview** and **Test Print** button
  - **Label Sizes**: `50 × 30 mm` (default), `40 × 30 mm`, `50 × 80 mm`, `40 × 20 mm`, `30 × 15 mm`, or **Custom mm** dimensions
  - **Layouts**: **QR Left**, **QR Right**, **QR Top**, or **Text Only**
  - **Content Toggles**: Independently show or hide **QR Code**, **Name**, **Location Path**, and **Asset ID**, plus optional default **Custom Text**
  - **Print Darkness & Copies**: 5 darkness levels (*Light* through *Max*) and configurable default copy count

---

## Tags & Custom Entity Types

- **Nested Tags Manager**: View all Homebox tags in a searchable, expandable tree (**Expand All** / **Collapse All**). Tap any tag to immediately filter your Inventory by that tag.
- **Create & Delete Tags**: Create top-level or nested child tags with custom color swatches and descriptions (keyboard-aware on mobile), or delete unused tags.
- **Manage Entity Types**: Open **Manage Entity Types** from Settings to view, create, edit, and delete Homebox Item and Location/Container entity types, automatically synced across all forms and views.

---

## Offline Support & Mobile PWA Experience

- **Installable PWA**: Install Homebox Pocket to your home screen on Android, iOS, or desktop (with guided iOS install instructions in Settings) for a full-screen, app-like experience.
- **Offline Queue & Automatic Sync**: If your connection drops while organizing a basement, garage, or storage unit, edits, new items, moves, tag updates, and photo uploads are queued locally on your device. An indicator banner shows offline/pending status, lets you inspect or retry queued changes, and syncs automatically as soon as you're back online.
- **Thumb-Friendly Mobile Navigation**:
  - Permanent bottom navigation bar (**Inventory**, **Locations**, **Tags**, **Settings**)
  - Tap **Homebox Pocket** in the top bar anytime to return straight to Inventory
  - Smart swipe-back / browser-back navigation steps cleanly backward through modals, items, sub-locations, and tabs down to Inventory without accidentally closing the app

---

## Settings, Backup & Restore

- **Homebox Server Connection**: Sign in with your self-hosted Homebox server URL, email/username, and password, view your active account session, and run a one-tap **Test Connection**.
- **Organized Settings Hub**: Dedicated sub-pages for **AI & Voice Settings**, **Printer & Label Settings**, and **Manage Entity Types**, plus **Image Upload Size** controls.
- **Backup & Restore Settings**: Export your Server URL, AI & Voice settings, custom instructions, Printer & Label configuration, Image Upload Size, view mode, and recent searches to a timestamped JSON file—with an optional toggle to include your active sign-in session for quick setup on another device—and restore from a backup file anytime.
- **Version & Release Notes**: Check your current app version and browse the full changelog directly at the bottom of Settings.
