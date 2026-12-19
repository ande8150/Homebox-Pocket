export interface AppRelease {
  version: string;
  date: string;
  changes: string[];
}

/**
 * Single source of truth for Homebox Pocket's version number and release notes.
 * Add a new entry at the top of APP_RELEASES and bump package.json whenever a
 * new update is published.
 */
export const APP_RELEASES: AppRelease[] = [
  {
    version: '1.20.3',
    date: 'Dec 18, 2026',
    changes: [
      'Added a QR code scan button on the right side of the Parent Location / Tote field (matching the Asset ID scan button) when editing items or locations, adding new items, bulk moving, and bulk creating so you can scan any location or tote label to assign it instantly.',
      'Added a Scan Again button to the QR scanner whenever a scan needs a quick retry (such as scanning an Item instead of a Location or Tote).',
    ],
  },
  {
    version: '1.20.2',
    date: 'Dec 18, 2026',
    changes: [
      'Updated QR code scanning (and Live Camera QR detection) to extract the entity UUID or Asset ID and look up its current type directly from Homebox instead of relying on the /item/ or /location/ path printed in the QR URL.',
      'Scanning older printed labels for items that were later converted into locations or totes (or vice versa) now automatically opens the correct Location or Item page layout.',
    ],
  },
  {
    version: '1.20.1',
    date: 'Dec 18, 2026',
    changes: [
      'Replaced long flat location dropdowns with a hierarchical, searchable location picker when adding new items, editing or moving existing items and locations, bulk creating, and filtering inventory or reports.',
      'Shows top-level locations first with tap-to-expand sub-locations and totes, full breadcrumb path previews, and an instant search box to narrow down any nested location or tote.',
    ],
  },
  {
    version: '1.20.0',
    date: 'Dec 17, 2026',
    changes: [
      'Added a dedicated Inventory Report Generator page accessible from Settings with Location/Tote and Tag filtering plus live matching item and location counts.',
      'Added Complete Data (CSV) export covering all matching items and locations with every available Homebox API field (including purchase, warranty, notes, tags, and custom fields, without images).',
      'Added Visual Catalog (PDF) export presenting each item as an individual card grouped by location, complete with embedded item photos and only the details that contain information.',
    ],
  },
  {
    version: '1.19.3',
    date: 'Dec 17, 2026',
    changes: [
      'Added a Locations in Results toggle (Hide Locations / Show Locations) on the Filter & Sort Inventory sheet so you can include or hide locations and totes alongside items in Inventory and search results, with full support for sorting, Image/Asset ID/Tag/Location filters, and saved preferences across reloads.',
    ],
  },
  {
    version: '1.19.2',
    date: 'Dec 17, 2026',
    changes: [
      'Added the QR Code Scan button to the bottom action bar on both the Locations and Tags pages so you can scan item or location labels from any browse tab.',
    ],
  },
  {
    version: '1.19.1',
    date: 'Dec 17, 2026',
    changes: [
      'Saved your Inventory sort order, sort direction, Images filter, Asset ID filter, Location/Tote filter, and Tag filter automatically so they stay active across app reloads and tab switches (and are included in settings backups).',
    ],
  },
  {
    version: '1.19.0',
    date: 'Dec 17, 2026',
    changes: [
      'Upgraded the default real-time Voice Assistant to Gemini Live 1 with Low thinking depth for faster, more reliable Homebox tool calls and inventory actions.',
      'Added a Gemini Live Model selector in Settings → AI & Voice Settings so you can switch between Gemini Live 1 (default) and Gemini Live Duplex 1 (ultra-responsive full-duplex audio over Live Interactions) anytime, with Live Camera continuing to respond only when you speak.',
    ],
  },
  {
    version: '1.18.2',
    date: 'Dec 17, 2026',
    changes: [
      'Added full Homebox tag management to both Gemini Live Voice and Text Assistant so you can add or remove tags on totes/locations (including by tote number such as “37” or “000-037”), individual items, all items inside a tote, or newly created items—without putting tags into notes.',
      'Updated the Assistant confirmation cards (both single and batch) to display clear tag additions, newly created tags, and tag removals before saving to Homebox.',
    ],
  },
  {
    version: '1.18.1',
    date: 'Dec 17, 2026',
    changes: [
      'Improved thermal label text layout so item and location names automatically wrap across all available vertical rows on the label and step down font size gracefully when needed, instead of cutting off after two lines when extra room is available.',
    ],
  },
  {
    version: '1.18.0',
    date: 'Dec 12, 2026',
    changes: [
      'Added full Location editing via an Edit icon on every Location page, supporting name, Entity ID (with inline QR scanning), Entity Type, Parent Location (with circular nesting protection), Tags, Description, Notes, and Photo/File Attachments.',
      'Added Entity Type editing directly on every Item detail page so items and locations can be reclassified to any Homebox entity type.',
    ],
  },
  {
    version: '1.17.0',
    date: 'Dec 10, 2026',
    changes: [
      'Added Photo Lookup in the Assistant chat bar (Take Photo or Upload Photo) so Gemini identifies items against your Homebox inventory, visually compares top candidate items’ stored Homebox photos side-by-side, and automatically decodes any Homebox QR code labels found in the photo.',
      'Added a toggleable Live Camera viewfinder inside Gemini Live Voice Chat (off by default, with rear/front camera flip, 1 FPS video streaming, automatic live Homebox QR code recognition, and a Snap & Compare button for deep photo comparison).',
      'Added a one-tap Add Item with Photo handoff whenever a photographed item is not yet in Homebox, opening Add Item with your photo and Gemini’s suggested name and description pre-filled.',
    ],
  },
  {
    version: '1.16.2',
    date: 'Dec 10, 2026',
    changes: [
      'Cleaned up the Location page header: removed the truncated location title beside the Print, Move, and Bulk Create buttons, promoted the active location name to be larger and bolder inside the wrapped breadcrumb above, and pinned the full breadcrumb to the top of the screen while scrolling.',
    ],
  },
  {
    version: '1.16.1',
    date: 'Dec 10, 2026',
    changes: [
      'Updated Backup & Restore Settings (schema v2, backward-compatible with v1 backups) to fully export and restore all Printer & Label settings alongside AI & Voice settings, Image Upload Size, Server URL, optional sign-in session, and app preferences, with detailed restore summaries.',
    ],
  },
  {
    version: '1.16.0',
    date: 'Dec 10, 2026',
    changes: [
      'Added direct Bluetooth LE thermal label printing for the Niimbot B1 (and compatible Niimbot BLE printers) via Web Bluetooth.',
      'Added a dedicated Printer & Label Settings sub-page in Settings to pair your printer, configure brand/model, print darkness, label size (50 × 30 mm default plus presets and custom mm), switchable layouts, content toggles (QR Code, Name, Location Path, Asset ID), optional custom text, default copy count, and a live thermal preview with Test Print.',
      'Added a Print Label icon to every Item Detail page and Location page opening a quick Print pop-up with live thermal preview, copy count stepper, per-print custom text override, live Bluetooth connection & print progress updates, automatic close on success, and detailed error diagnostics on failure.',
    ],
  },
  {
    version: '1.15.1',
    date: 'Dec 10, 2026',
    changes: [
      'Consolidated Voice & Audio, Gemini Model, AI Item Creation Instructions, and AI Assistant Instructions into a dedicated AI & Voice Settings sub-page to keep the main Settings page cleaner.',
    ],
  },
  {
    version: '1.15.0',
    date: 'Dec 10, 2026',
    changes: [
      'Added a Manage Entity Types option in Settings opening a dedicated page to view, create, edit, and delete Homebox entity types (both Item and Location/Container types), with automatic syncing across the app.',
    ],
  },
  {
    version: '1.14.4',
    date: 'Dec 10, 2026',
    changes: [
      'Cleaned up the Item Detail header card with a larger featured photo, a dedicated full-width item name row that wraps cleanly across lines, and removed duplicate Take/Upload Photo links from the top (keeping them in the Attachments section below).',
    ],
  },
  {
    version: '1.14.3',
    date: 'Dec 10, 2026',
    changes: [
      'Enabled selecting Sub-Locations and Totes inside a Location page (via Select or long-press) for bulk Move operations—either on their own or alongside items—including locations that contain only sub-locations.',
    ],
  },
  {
    version: '1.14.2',
    date: 'Dec 10, 2026',
    changes: [
      'Fixed sub-locations inside a location page so Totes and all custom location entity types now appear in the Sub-Locations section with clear type labels and icons.',
      'Improved location tree syncing to preserve entity type metadata and attach any nested location or tote entities omitted from the upstream tree response.',
    ],
  },
  {
    version: '1.14.1',
    date: 'Dec 10, 2026',
    changes: [
      'Fixed multi-item and multi-location moves in Gemini Voice and Text Assistant so all requested items or totes are collected and shown together in a single batch confirmation card.',
      'Added Confirm All (with live progress), Cancel All, and per-item remove buttons on batch confirmation cards so you can review and apply multiple moves at once.',
    ],
  },
  {
    version: '1.14.0',
    date: 'Dec 10, 2026',
    changes: [
      'Added a Move button on every Location page header to change its parent location—or move it to Top Level (No Parent)—with automatic circular-nesting protection and full hierarchy path labels.',
      'Enabled multi-select bulk moving of locations and totes in both Inventory search results (alone or alongside items) and the Locations tab tree & search view.',
      'Added a dedicated move_location tool and updated system instructions for both Gemini Live Voice and Text Assistant so Gemini reliably moves locations and totes to a new parent or top level without false refusals.',
    ],
  },
  {
    version: '1.13.4',
    date: 'Dec 10, 2026',
    changes: [
      'Changed entity type refreshing to run on demand when tapping the Refresh / Sync button on the menu bar (Inventory, Locations, or Tags) instead of refetching every time the Create or Bulk Create screen opens.',
    ],
  },
  {
    version: '1.13.3',
    date: 'Dec 10, 2026',
    changes: [
      'Entity types are now refreshed live from your Homebox server every time you open the Create or Bulk Create screen (bypassing the 5-minute server cache) so newly added entity types appear immediately.',
    ],
  },
  {
    version: '1.13.2',
    date: 'Dec 10, 2026',
    changes: [
      'Cleaned up built-in Homebox entity type names so translation keys like global.item and global.location display cleanly as Item and Location.',
    ],
  },
  {
    version: '1.13.1',
    date: 'Dec 10, 2026',
    changes: [
      'Fixed the Entity Type picker always falling back to legacy Item/Location types so all custom Homebox entity types (such as Tote) now load properly from your Homebox server.',
    ],
  },
  {
    version: '1.13.0',
    date: 'Dec 10, 2026',
    changes: [
      'Added an Entity Type dropdown with Item/Location indicators to both the single Create screen and the Bulk Create workflow (with a default type selector and per-item overrides), defaulting to Item while supporting all existing Homebox entity types such as Locations, Totes, and Shelves.',
      'Automatically hides item-only fields (Quantity, Manufacturer, Model Number, and Serial Number) when creating or viewing location entity types while keeping photo attachments, QR label scanning, and location-aware Gemini photo auto-fill available.',
      'Creating a single location entity now opens its detail screen directly and refreshes your locations tree.',
    ],
  },
  {
    version: '1.12.1',
    date: 'Dec 10, 2026',
    changes: [
      'Fixed QR code Asset ID extraction so repeated dashes (such as 000--296) are automatically normalized to a single dash (000-296) when populating the Asset ID field or looking up items.',
    ],
  },
  {
    version: '1.12.0',
    date: 'Dec 10, 2026',
    changes: [
      'Upgraded the QR scanner to open at 2x hardware zoom by default, added 1x / 2x / 3x preset buttons with - / + fine zoom controls, added an optional camera lens switcher for multi-camera phones, and included a flashlight toggle when supported.',
    ],
  },
  {
    version: '1.11.0',
    date: 'Dec 10, 2026',
    changes: [
      'Added a QR code scan button inside the Asset ID field on both the Add Inventory Item and Bulk Create review screens so you can scan a pre-printed Homebox label to assign its Asset ID directly.',
    ],
  },
  {
    version: '1.10.2',
    date: 'Dec 7, 2026',
    changes: [
      'Added a local date-and-time timestamp to exported settings backup filenames so multiple exports on the same day do not overwrite each other.',
    ],
  },
  {
    version: '1.10.1',
    date: 'Dec 7, 2026',
    changes: [
      'Tapping the keyboard Search (magnifying glass) key in Inventory, Locations, or Tags search bars now closes the on-screen keyboard immediately so search results are visible.',
    ],
  },
  {
    version: '1.10.0',
    date: 'Dec 7, 2026',
    changes: [
      'Added the ability to delete attachments and choose the featured picture for an item directly on the Item Detail page and inside the full-screen image viewer.',
    ],
  },
  {
    version: '1.9.2',
    date: 'Dec 7, 2026',
    changes: [
      'Fixed AI Assistant Instructions not being followed reliably and passed full parent location hierarchies into both Gemini Live and Text Assistant tool results so location answers can include every parent location.',
    ],
  },
  {
    version: '1.9.1',
    date: 'Dec 7, 2026',
    changes: [
      'Voice Assistant now immediately ends the voice chat and closes the microphone as soon as you tap into the text prompt.',
    ],
  },
  {
    version: '1.9.0',
    date: 'Dec 7, 2026',
    changes: [
      'Added Backup & Restore Settings in Settings to export and import your server URL, AI instructions, voice, model, view mode, and recent search preferences as a JSON file (with optional sign-in session transfer).',
    ],
  },
  {
    version: '1.8.0',
    date: 'Dec 7, 2026',
    changes: [
      'Added AI Assistant Instructions in Settings to customize how both the Gemini Live voice assistant and text assistant respond to prompts.',
      'Renamed Labels to Tags across the entire app to match Homebox terminology while maintaining compatibility with older servers.',
      'Added Expand All and Contract All controls for the nested tree views on the Locations and Tags pages.',
      'Fixed the Create Tag sheet on mobile so focused inputs stay visible above the on-screen keyboard and scroll smoothly.',
    ],
  },
  {
    version: '1.7.0',
    date: 'Dec 7, 2026',
    changes: [
      'Added Bulk Create from location pages to capture or upload multiple photos, optionally detect and auto-crop multiple items per photo, apply batch tags, review items as Gemini finishes analyzing them, and auto-resume after reloads.',
      'Improved bulk photo analysis reliability with compact JPEG preparation, image MIME detection, retry handling, and automatic fallback from retired Gemini models.',
      'Added partial-word inventory search and an Offline Queue that stores item, tag, and photo changes locally while offline and syncs automatically once back online.',
    ],
  },
  {
    version: '1.6.0',
    date: 'Dec 6, 2026',
    changes: [
      'Added Gemini photo identification in Create Item to auto-fill Name, Description, Manufacturer, Model Number, Serial Number, and recommended Labels, plus custom instructions in Settings.',
      'Added separate Take Photo (camera) and Upload Photo (device library) options when creating or editing items.',
      'Added Manufacturer, Model Number, and Serial Number fields to both Create Item and Item Details.',
      'Swiping back now steps cleanly back through modals, items, locations, and tabs to Inventory without exiting the app.',
      'Made the Inventory sort indicator always visible and tappable to open Filter & Sort, and fixed bottom navigation visibility on Settings.',
    ],
  },
  {
    version: '1.5.0',
    date: 'Dec 6, 2026',
    changes: [
      'Added app version number and release notes at the bottom of Settings.',
      'Added sort options (Alphabetical, Created, Modified, Recently Viewed) with Ascending and Descending order in the Inventory filter menu.',
      'Added filters for Has/Missing Images and Has/Missing Asset ID.',
      'Added a quick dropdown showing your last 5 searches when tapping the search box.',
      'Fixed attachment file sizes on item pages and made the top "Homebox Pocket" title return to Inventory.',
    ],
  },
  {
    version: '1.4.0',
    date: 'Dec 6, 2026',
    changes: [
      'Added Gemini Live real-time two-way voice chat with selectable voices, voice preview, and Browser Speech fallback.',
      'Typed assistant prompts now respond silently in text only.',
      'Added a Gemini model selector in Settings.',
    ],
  },
  {
    version: '1.3.0',
    date: 'Dec 6, 2026',
    changes: [
      'Locations now show items from sub-locations and totes, with sub-locations selectable at the top.',
      'Moved the Inventory, Locations, Labels, and Settings menu permanently to the bottom of the screen.',
      'Added full-screen pinch-to-zoom image viewing with download and full location paths on item cards.',
    ],
  },
];

export const LATEST_RELEASE: AppRelease = APP_RELEASES[0];
export const APP_VERSION: string = LATEST_RELEASE.version;
