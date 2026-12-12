import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Box,
  Check,
  FolderTree,
  Loader2,
  Lock,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { HomeboxEntityType, HomeboxSettings } from '../types/homebox';
import {
  createEntityType,
  deleteEntityType,
  getEntityTypes,
  updateEntityType,
} from '../lib/homeboxApi';
import { useBackHandler } from '../hooks/useBackNavigation';

interface EntityTypesManagerViewProps {
  open: boolean;
  settings: HomeboxSettings;
  initialEntityTypes: HomeboxEntityType[];
  onClose: () => void;
  onEntityTypesChanged: () => void;
}

export function EntityTypesManagerView({
  open,
  settings,
  initialEntityTypes,
  onClose,
  onEntityTypesChanged,
}: EntityTypesManagerViewProps) {
  const [types, setTypes] = useState<HomeboxEntityType[]>(initialEntityTypes);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create / Edit dialog state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingType, setEditingType] = useState<HomeboxEntityType | null>(null);
  const [formName, setFormName] = useState('');
  const [formIsLocation, setFormIsLocation] = useState(false);
  const [formDescription, setFormDescription] = useState('');
  const [formIcon, setFormIcon] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Delete confirmation dialog state
  const [deleteTarget, setDeleteTarget] = useState<HomeboxEntityType | null>(null);
  const [deleting, setDeleting] = useState(false);

  useBackHandler(open, onClose);
  useBackHandler(editorOpen, () => {
    if (!saving) setEditorOpen(false);
  });
  useBackHandler(Boolean(deleteTarget), () => {
    if (!deleting) setDeleteTarget(null);
  });

  const loadTypes = useCallback(
    async (forceRefresh = true) => {
      if (!settings.serverUrl.trim() || !settings.apiToken.trim()) {
        setTypes([]);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const list = await getEntityTypes(settings, forceRefresh);
        setTypes(list);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to load entity types from Homebox.'
        );
      } finally {
        setLoading(false);
      }
    },
    [settings]
  );

  useEffect(() => {
    if (open) {
      setNotice(null);
      setError(null);
      void loadTypes(true);
    }
  }, [open, loadTypes]);

  useEffect(() => {
    if (!open) {
      setTypes(initialEntityTypes);
    }
  }, [open, initialEntityTypes]);

  const flashNotice = (msg: string) => {
    setNotice(msg);
  };

  const openCreateDialog = () => {
    setEditingType(null);
    setFormName('');
    setFormIsLocation(false);
    setFormDescription('');
    setFormIcon('');
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditDialog = (et: HomeboxEntityType) => {
    setEditingType(et);
    setFormName(et.name);
    setFormIsLocation(Boolean(et.isLocation));
    setFormDescription(et.description || '');
    setFormIcon(et.icon || '');
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedName = formName.trim();
    if (!cleanedName) {
      setFormError('Enter a name for this entity type.');
      return;
    }

    setSaving(true);
    setFormError(null);
    setError(null);

    try {
      if (editingType) {
        await updateEntityType(settings, editingType.id, {
          name: cleanedName,
          isLocation: formIsLocation,
          description: formDescription.trim(),
          icon: formIcon.trim(),
        });
        setEditorOpen(false);
        flashNotice(`Updated "${cleanedName}".`);
      } else {
        await createEntityType(settings, {
          name: cleanedName,
          isLocation: formIsLocation,
          description: formDescription.trim() || undefined,
          icon: formIcon.trim() || undefined,
        });
        setEditorOpen(false);
        flashNotice(`Created "${cleanedName}".`);
      }

      await loadTypes(true);
      onEntityTypesChanged();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to save entity type.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setError(null);
    const targetName = deleteTarget.name;
    try {
      await deleteEntityType(settings, deleteTarget.id);
      setDeleteTarget(null);
      flashNotice(`Deleted "${targetName}".`);
      await loadTypes(true);
      onEntityTypesChanged();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Failed to delete "${targetName}".`
      );
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  if (!open) return null;

  const isLegacyServer =
    types.length > 0 && types.every((t) => t.id.startsWith('legacy-'));

  const sortedTypes = [...types].sort((a, b) => {
    if (Boolean(a.isSystem) !== Boolean(b.isSystem)) {
      return a.isSystem ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  return (
    <div className="fixed inset-0 z-50 bg-[#0B0D10] overflow-y-auto">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-20 bg-[#0B0D10]/95 backdrop-blur-md border-b border-white/[0.08] pt-safe">
        <div className="max-w-2xl mx-auto px-4 h-[54px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Back to Settings"
              className="min-w-[40px] min-h-[40px] -ml-2 rounded-xl flex items-center justify-center text-[#9AA2B1] hover:text-white hover:bg-white/[0.06] shrink-0 transition-colors"
            >
              <ArrowLeft size={20} />
            </button>
            <div className="min-w-0 flex items-baseline gap-2">
              <h1 className="text-base font-bold text-[#F3F5F8] truncate">
                Entity Types
              </h1>
              {!loading && (
                <span className="text-xs font-mono tabular-nums text-[#7D8596]">
                  {types.length}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadTypes(true)}
            disabled={loading}
            aria-label="Refresh entity types"
            className="min-w-[40px] min-h-[40px] rounded-xl bg-[#14171D] hover:bg-[#1C2028] border border-white/[0.08] text-[#9AA2B1] hover:text-white flex items-center justify-center shrink-0 transition-colors"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin text-amber-400' : ''} />
          </button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-4 pb-28 space-y-4">
        <p className="text-xs text-[#8E96A4] leading-relaxed">
          Entity types define whether a Homebox record behaves as a trackable{' '}
          <span className="text-amber-300 font-medium">Item</span> or a container{' '}
          <span className="text-sky-300 font-medium">Location</span> (such as rooms, shelves,
          or totes).
        </p>

        {isLegacyServer && (
          <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3.5 flex items-start gap-2.5 text-xs text-amber-200">
            <AlertCircle size={17} className="text-amber-400 shrink-0 mt-0.5" />
            <span>
              Your Homebox server is using the legacy API. Creating, editing, or deleting
              custom entity types requires Homebox v0.26 or newer.
            </span>
          </div>
        )}

        {error && (
          <div className="rounded-2xl bg-rose-500/10 border border-rose-500/30 p-3.5 flex items-start justify-between gap-2.5 text-xs text-rose-200">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle size={17} className="text-rose-400 shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="text-rose-300/80 hover:text-white shrink-0"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {notice && (
          <div className="rounded-2xl bg-emerald-500/15 border border-emerald-500/35 p-3.5 flex items-center justify-between gap-2 text-xs text-emerald-300 font-medium">
            <div className="flex items-center gap-2 min-w-0">
              <Check size={16} className="shrink-0" />
              <span className="truncate">{notice}</span>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notice"
              className="text-emerald-300/80 hover:text-white shrink-0"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {loading && types.length === 0 ? (
          <div className="py-16 flex flex-col items-center gap-3 text-[#8E96A4]">
            <Loader2 size={26} className="animate-spin text-amber-400" />
            <p className="text-sm">Loading entity types...</p>
          </div>
        ) : sortedTypes.length === 0 ? (
          <div className="rounded-2xl bg-[#14171D] border border-white/[0.07] p-8 text-center space-y-3">
            <p className="text-sm text-[#9AA2B1]">No entity types found on your server.</p>
            {!isLegacyServer && (
              <button
                type="button"
                onClick={openCreateDialog}
                className="min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold inline-flex items-center gap-2"
              >
                <Plus size={16} />
                Create Entity Type
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {sortedTypes.map((et) => {
              const isTote = et.name.toLowerCase().includes('tote');
              const canEdit = !isLegacyServer && !et.isSystem;
              const canDelete = !isLegacyServer && !et.isSystem;

              return (
                <div
                  key={et.id}
                  className="rounded-2xl bg-[#14171D] border border-white/[0.08] p-4 flex items-start justify-between gap-3"
                >
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    <div
                      className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                        et.isLocation
                          ? 'bg-sky-500/15 border-sky-500/30 text-sky-400'
                          : 'bg-amber-500/15 border-amber-500/30 text-amber-400'
                      }`}
                    >
                      {et.isLocation ? (
                        isTote ? (
                          <Box size={19} />
                        ) : (
                          <FolderTree size={19} />
                        )
                      ) : (
                        <Package size={19} />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-sm font-bold text-[#F3F5F8] break-words">
                          {et.name}
                        </h2>
                        {et.isSystem && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#7D8596]">
                            <Lock size={11} />
                            Built-in
                          </span>
                        )}
                      </div>

                      <p className="text-xs flex items-center gap-1.5 flex-wrap">
                        <span
                          className={
                            et.isLocation
                              ? 'text-sky-300 font-medium'
                              : 'text-amber-300 font-medium'
                          }
                        >
                          {et.isLocation ? 'Location / Container' : 'Item'}
                        </span>
                        {et.icon && (
                          <>
                            <span className="text-[#4B5262]">·</span>
                            <span className="font-mono text-[11px] text-[#7D8596]">
                              {et.icon}
                            </span>
                          </>
                        )}
                      </p>

                      {et.description && (
                        <p className="text-xs text-[#8E96A4] leading-relaxed break-words">
                          {et.description}
                        </p>
                      )}
                    </div>
                  </div>

                  {(canEdit || canDelete) && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => openEditDialog(et)}
                          aria-label={`Edit ${et.name}`}
                          title={`Edit ${et.name}`}
                          className="min-w-[40px] min-h-[40px] rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.08] text-[#CBD2DF] hover:text-amber-300 flex items-center justify-center transition-colors"
                        >
                          <Pencil size={15} />
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(et)}
                          aria-label={`Delete ${et.name}`}
                          title={`Delete ${et.name}`}
                          className="min-w-[40px] min-h-[40px] rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 text-rose-400 flex items-center justify-center transition-colors"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Bottom Thumb-Zone Action Bar */}
      <div className="fixed bottom-0 left-0 right-0 z-20 p-3 pb-safe bg-[#0F1217]/95 backdrop-blur-md border-t border-white/[0.08]">
        <div className="max-w-2xl mx-auto flex items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[48px] px-4 rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-[#E5E9F0] text-sm font-medium inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors"
          >
            <ArrowLeft size={17} />
            <span>Back</span>
          </button>

          <button
            type="button"
            onClick={openCreateDialog}
            disabled={isLegacyServer}
            className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-lg shadow-amber-500/15 disabled:opacity-45 transition-colors"
          >
            <Plus size={18} strokeWidth={2.3} />
            <span>New Entity Type</span>
          </button>
        </div>
      </div>

      {/* Create / Edit Entity Type Sheet */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
          <div className="w-full sm:max-w-md max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl overflow-hidden">
            <div className="sm:hidden pt-3 pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-white/20" />
            </div>

            <div className="px-5 py-3.5 flex items-center justify-between border-b border-white/[0.07]">
              <h2 className="text-base font-bold text-[#F3F5F8]">
                {editingType ? `Edit "${editingType.name}"` : 'New Entity Type'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  if (!saving) setEditorOpen(false);
                }}
                disabled={saving}
                aria-label="Close dialog"
                className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-[#8E96A4] hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveForm} className="p-5 overflow-y-auto space-y-4">
              {formError && (
                <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 flex items-start gap-2 text-xs text-rose-200">
                  <AlertCircle size={15} className="text-rose-400 shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="entity-type-name"
                  className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
                >
                  Name
                </label>
                <input
                  id="entity-type-name"
                  type="text"
                  required
                  autoFocus
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g., Tote, Shelf, Toolbox, Electronics"
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                  Behavior
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setFormIsLocation(false)}
                    disabled={saving}
                    className={`p-3 rounded-xl border text-left space-y-1 transition-colors ${
                      !formIsLocation
                        ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                        : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      <Package
                        size={16}
                        className={!formIsLocation ? 'text-amber-400' : 'text-[#8E96A4]'}
                      />
                      <span>Item</span>
                    </div>
                    <p className="text-[11px] text-[#8E96A4] leading-snug">
                      Trackable item with quantity, model &amp; serial fields.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setFormIsLocation(true)}
                    disabled={saving}
                    className={`p-3 rounded-xl border text-left space-y-1 transition-colors ${
                      formIsLocation
                        ? 'bg-sky-500/15 border-sky-500/60 text-sky-200'
                        : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      <FolderTree
                        size={16}
                        className={formIsLocation ? 'text-sky-400' : 'text-[#8E96A4]'}
                      />
                      <span>Location</span>
                    </div>
                    <p className="text-[11px] text-[#8E96A4] leading-snug">
                      Container that holds items and sub-locations.
                    </p>
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="entity-type-description"
                  className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
                >
                  Description <span className="text-[#6B7280]">(optional)</span>
                </label>
                <input
                  id="entity-type-description"
                  type="text"
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Short note about how this type is used..."
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                />
              </div>

              <div>
                <label
                  htmlFor="entity-type-icon"
                  className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
                >
                  Icon Name <span className="text-[#6B7280]">(optional)</span>
                </label>
                <input
                  id="entity-type-icon"
                  type="text"
                  value={formIcon}
                  onChange={(e) => setFormIcon(e.target.value)}
                  placeholder="e.g., box, archive, folder"
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                />
              </div>

              <div className="pt-2 pb-safe grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  disabled={saving}
                  className="min-h-[48px] rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-sm font-medium text-[#E5E9F0]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !formName.trim()}
                  className="min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50 transition-colors"
                >
                  {saving ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : editingType ? (
                    <Save size={16} />
                  ) : (
                    <Plus size={17} />
                  )}
                  <span>
                    {saving
                      ? 'Saving...'
                      : editingType
                      ? 'Save Changes'
                      : 'Create Type'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Entity Type Confirmation Dialog */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#14171D] border border-white/[0.1] p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-[#F3F5F8]">Delete entity type?</h3>
            <p className="mt-2 text-sm text-[#9AA2B1] leading-relaxed">
              Remove <strong className="text-[#F3F5F8]">{deleteTarget.name}</strong> from your
              Homebox server? Homebox will prevent deletion if existing items or locations
              still use this type.
            </p>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="min-h-[46px] rounded-xl bg-[#1C2028] hover:bg-[#252A35] text-sm font-medium text-[#E5E9F0] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
                className="min-h-[46px] rounded-xl bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
              >
                {deleting ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Trash2 size={16} />
                )}
                <span>{deleting ? 'Deleting...' : 'Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
