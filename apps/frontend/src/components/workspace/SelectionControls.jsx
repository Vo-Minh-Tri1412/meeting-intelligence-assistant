import { FiCheckSquare, FiSquare, FiTrash2, FiX } from "react-icons/fi";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

/** Toolbar part of multi-select delete ("Select" → "Select all" / "Delete selected (N)" / cancel). */
export function SelectionToolbar({
  selecting, selectedCount, selectableCount, deleting,
  onStart, onCancel, onToggleAll, onDelete, emptyHint = "Nothing here you can delete",
}) {
  const t = useT();
  if (!selecting) {
    return (
      <button className="view-toggle media-select-start" onClick={onStart} disabled={!selectableCount}
        title={selectableCount ? i18nT("Select to delete") : emptyHint}>
        <FiCheckSquare /> {t("Select")}
      </button>
    );
  }
  return (
    <>
      <button className="view-toggle media-select-all" onClick={onToggleAll} disabled={!selectableCount}>
        {selectedCount && selectedCount === selectableCount ? i18nT("Deselect all") : i18nT("Select all")}
      </button>
      <button className="media-delete-selected" onClick={onDelete} disabled={!selectedCount || deleting}>
        <FiTrash2 /> {deleting ? t("Deleting…") : t("Delete selected ({count})", { count: selectedCount })}
      </button>
      <button className="view-toggle" onClick={onCancel} aria-label={t("Cancel selection")}><FiX /></button>
    </>
  );
}

/** Checkbox shown on a card while selecting. */
export function SelectBox({ checked, disabled, onToggle, disabledHint = "Only the owner/host can delete this" }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className="media-select-box"
      disabled={disabled} title={disabled ? disabledHint : i18nT("Select to delete")} onClick={onToggle}>
      {checked ? <FiCheckSquare /> : <FiSquare />}
    </button>
  );
}
