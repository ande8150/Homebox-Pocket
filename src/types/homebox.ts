export type ImageResizePreset = 'small' | 'medium' | 'large' | 'original';
export type VoiceEngine = 'live' | 'standard';
export type LiveModelId = 'gemini-live-1' | 'gemini-live-duplex-1';

export type PrinterBrand = 'niimbot';
export type NiimbotModelId = 'B1' | 'auto' | 'B1_PRO' | 'B21' | 'B3S' | 'D110';
export type LabelSizePreset = '50x30' | '40x30' | '50x80' | '40x20' | '30x15' | 'custom';
export type LabelLayoutStyle = 'qr-left' | 'qr-right' | 'qr-top' | 'text-only';

export interface LabelFieldOptions {
  showQrCode: boolean;
  showName: boolean;
  showLocation: boolean;
  showAssetId: boolean;
}

export interface PrinterLabelSettings {
  brand: PrinterBrand;
  model: NiimbotModelId;
  labelSizePreset: LabelSizePreset;
  customWidthMm: number;
  customHeightMm: number;
  layout: LabelLayoutStyle;
  density: number;
  defaultCopies: number;
  fields: LabelFieldOptions;
  customText: string;
}

export interface PrintLabelPayload {
  kind: 'item' | 'location';
  id: string;
  name: string;
  locationPath?: string;
  assetId?: string;
  entityTypeName?: string;
}

export interface HomeboxUserSelf {
  id?: string;
  name?: string;
  email?: string;
  groupName?: string;
  isOwner?: boolean;
  isSuperuser?: boolean;
}

export interface HomeboxSettings {
  serverUrl: string;
  /** Session bearer token returned by POST /api/v1/users/login */
  apiToken: string;
  tokenExpiresAt?: string;
  user?: HomeboxUserSelf | null;
  imageResizePreset: ImageResizePreset;
  geminiModel: string;
  voiceEngine: VoiceEngine;
  liveModel: LiveModelId;
  liveVoiceName: string;
  browserVoiceURI: string;
  itemCreationInstructions: string;
  assistantInstructions: string;
  printer: PrinterLabelSettings;
}

export interface VoicePreviewResponse {
  audioBase64: string;
  mimeType: string;
  voiceName: string;
}

export interface ItemIdentifyResponse {
  name: string;
  description: string;
  manufacturer: string;
  modelNumber: string;
  serialNumber: string;
  recommendedLabelIds: string[];
  recommendedNewLabels: string[];
}

export interface BulkIdentifiedItem extends ItemIdentifyResponse {
  /** Optional normalized 0-1000 bounding box [ymin, xmin, ymax, xmax] in multi-item mode */
  box2d?: [number, number, number, number];
}

export interface BulkIdentifyPhotoResponse {
  items: BulkIdentifiedItem[];
}

export interface HomeboxLocationRef {
  id: string;
  name: string;
  description?: string;
}

export interface HomeboxLocationSummary extends HomeboxLocationRef {
  itemCount?: number;
  entityType?: HomeboxEntityTypeRef | null;
  entityTypeId?: string;
  entityTypeName?: string;
  isLocation?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface HomeboxLocationTreeNode {
  id: string;
  name: string;
  description?: string;
  type?: string;
  entityType?: HomeboxEntityTypeRef | null;
  entityTypeId?: string;
  entityTypeName?: string;
  isLocation?: boolean;
  children?: HomeboxLocationTreeNode[];
}

export interface HomeboxLabel {
  id: string;
  name: string;
  description?: string;
  color?: string;
  parentId?: string | null;
  parent?: {
    id: string;
    name?: string;
  } | null;
}

export interface HomeboxLabelTreeNode extends HomeboxLabel {
  children?: HomeboxLabelTreeNode[];
}

export interface HomeboxAttachment {
  id: string;
  type?: string;
  title?: string;
  primary?: boolean;
  mimeType?: string;
  path?: string;
  size?: number;
  fileSize?: number;
  sizeBytes?: number;
  thumbnail?: {
    id: string;
    path?: string;
  };
  createdAt?: string;
  updatedAt?: string;
}

export interface HomeboxEntityTypeRef {
  id: string;
  name?: string;
  isLocation?: boolean;
}

export interface HomeboxEntityType {
  id: string;
  name: string;
  rawName?: string;
  description?: string;
  isLocation: boolean;
  icon?: string;
  isSystem?: boolean;
}

export interface HomeboxItemSummary {
  id: string;
  name: string;
  description?: string;
  quantity: number;
  insured?: boolean;
  archived?: boolean;
  assetId?: string;
  imageId?: string;
  thumbnailId?: string;
  location?: HomeboxLocationRef | null;
  parent?: HomeboxLocationRef | null;
  labels?: HomeboxLabel[];
  tags?: HomeboxLabel[];
  entityType?: HomeboxEntityTypeRef | null;
  entityTypeId?: string;
  entityTypeName?: string;
  isLocation?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface HomeboxItemDetail extends HomeboxItemSummary {
  notes?: string;
  serialNumber?: string;
  modelNumber?: string;
  manufacturer?: string;
  purchasePrice?: number;
  purchaseFrom?: string;
  purchaseTime?: string;
  warrantyExpires?: string;
  warrantyDetails?: string;
  lifetimeWarranty?: boolean;
  soldTo?: string;
  soldPrice?: number;
  soldNotes?: string;
  soldTime?: string;
  syncChildItemsLocations?: boolean;
  fields?: Array<{
    id?: string;
    name: string;
    type: string;
    textValue?: string;
    numberValue?: number;
    booleanValue?: boolean;
  }>;
  attachments?: HomeboxAttachment[];
}

export type PendingVoiceActionType =
  | 'create_item'
  | 'move_location'
  | 'move_or_update_item'
  | 'delete_item';

export interface PendingVoiceAction {
  id: string;
  type: PendingVoiceActionType;
  itemId?: string;
  itemName: string;
  isLocation?: boolean;
  oldLocationId?: string;
  oldLocationName?: string;
  newLocationId?: string;
  newLocationName?: string;
  oldQuantity?: number;
  newQuantity?: number;
  oldDescription?: string;
  newDescription?: string;
  oldNotes?: string;
  newNotes?: string;
  existingTags?: string[];
  addTagIds?: string[];
  addTagNames?: string[];
  removeTagIds?: string[];
  removeTagNames?: string[];
  createTagNames?: string[];
  summary: string;
}

export interface VoiceQrMatchInfo {
  kind: 'item' | 'location';
  id: string;
  name: string;
  rawCode: string;
}

export interface VoiceSuggestedNewItem {
  name: string;
  description?: string;
  locationId?: string;
  locationName?: string;
}

export interface VoiceAssistResponse {
  reply: string;
  items: HomeboxItemSummary[];
  pendingAction: PendingVoiceAction | null;
  pendingActions?: PendingVoiceAction[];
  spokenText: string;
  qrMatch?: VoiceQrMatchInfo | null;
  comparedPhotoCount?: number;
  suggestedNewItem?: VoiceSuggestedNewItem | null;
}

export interface VoiceConfirmResponse {
  success: boolean;
  message: string;
  item?: HomeboxItemDetail | null;
}
